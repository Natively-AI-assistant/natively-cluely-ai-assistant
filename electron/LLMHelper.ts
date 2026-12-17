import { nativelyApiBase } from './services/nativelyApiBase'
import { nativelyIdentityHeaders } from './services/nativelyIdentity'
import { GoogleGenAI, ThinkingLevel } from "@google/genai"
import Groq from "groq-sdk"
import OpenAI from "openai"
import Anthropic from "@anthropic-ai/sdk"
import fs from "fs"
import os from "os"
import path from "path"
import { createHash, randomUUID } from "crypto"
import { ModelVersionManager, ModelFamily, TextModelFamily } from './services/ModelVersionManager'
import {
  HARD_SYSTEM_PROMPT, GROQ_SYSTEM_PROMPT, OPENAI_SYSTEM_PROMPT, CLAUDE_SYSTEM_PROMPT,
  UNIVERSAL_SYSTEM_PROMPT, UNIVERSAL_ANSWER_PROMPT, UNIVERSAL_WHAT_TO_ANSWER_PROMPT,
  UNIVERSAL_RECAP_PROMPT, UNIVERSAL_FOLLOWUP_PROMPT, UNIVERSAL_FOLLOW_UP_QUESTIONS_PROMPT, UNIVERSAL_ASSIST_PROMPT,
  CUSTOM_SYSTEM_PROMPT, CUSTOM_ANSWER_PROMPT, CUSTOM_WHAT_TO_ANSWER_PROMPT,
  CUSTOM_RECAP_PROMPT, CUSTOM_FOLLOWUP_PROMPT, CUSTOM_FOLLOW_UP_QUESTIONS_PROMPT, CUSTOM_ASSIST_PROMPT,
  CHAT_MODE_PROMPT, CORE_IDENTITY, EXECUTION_CONTRACT, IMAGE_TRUST_TRAILER
} from "./llm/prompts"
import {
  TINY_SYSTEM_PROMPT, TINY_ANSWER_PROMPT, TINY_WHAT_TO_ANSWER_PROMPT,
  TINY_RECAP_PROMPT, TINY_FOLLOWUP_PROMPT, TINY_FOLLOW_UP_QUESTIONS_PROMPT,
  TINY_ASSIST_PROMPT, TINY_BRAINSTORM_PROMPT, TINY_CLARIFY_PROMPT, TINY_CODE_HINT_PROMPT,
  TINY_PROMPTS_SET
} from "./llm/tinyPrompts"
import { gatewaySeatReadsImages, readsImages, resolveVision, resolveVisionAuto, type VisionFacts, type VisionModelState, type VisionVerdict } from "./llm/visionResolver"
import { forgetBreakersOfOtherSelections, orderVisionCandidates } from "./llm/visionOrdering"
import { hasOnDeviceScreenText, ON_DEVICE_SCREEN_REFUSED_MESSAGE } from "./context-intelligence/question/on-device-screen"
import { getVisionCapabilityStore, normalizeVisionBaseURL, storedVisionAnswer, storedVisionOverride, storedVisionTest, visionWireModel } from "./llm/visionCapabilityStore"
import { VisionProbe, VISION_PROBE_QUESTION, VISION_PROBE_SYSTEM } from "./llm/visionProbe"
import { parseOpenRouterVision } from "./llm/providerVisionData"
import { trimUserContentToFit, userContentRoomChars } from "./llm/localContextTrim"
import { orderNotesRungs, qualifiesForNotes, resolveModelLimits, type ModelLimits } from "./llm/notesModelLimits"
import { getModelCapabilities, ollamaRequestContext, selectPromptTier, estimateTokens, truncateTranscriptToFit, getOpenAiMaxOutput, getOpenAiReasoningEffort, claudeAcceptsSamplingParams, claudeThinkingParam, claudeLowLatencyEffort, type OpenAiReasoningEffort, type PromptTier, type ModelCapabilities } from "./llm/modelCapabilities"
import { GeminiPromptCache } from "./llm/GeminiPromptCache"
import {
  OPENCODE_ANTHROPIC_BASE,
  OPENCODE_GOOGLE_BASE,
  OPENCODE_MAX_OUTPUT_TOKENS,
  OPENCODE_MESSAGES_FALLBACK_TOKENS,
  OPENCODE_OPENAI_BASE,
} from './llm/opencode/constants'
import {
  opencodeFastReasoningEffort,
  opencodeMetaForRoute,
  opencodePresetMeta,
  opencodeRoutes,
  resolveOpencodeFamily,
  type OpencodeRouteChoice,
} from './llm/opencode/catalog'
import { probeOpencodeGoAccess } from './llm/opencode/probe'
import type { OpencodeApiFamily, OpencodeGoAccess, OpencodeModelMeta } from './llm/opencode/types'
import {
  OPENCODE_EMPTY_ANSWER,
  opencodeError,
  opencodeGoOnlyError,
  opencodeGoRefused,
  opencodePaygWantsGo,
  opencodeRejectsOutputCap,
  opencodeRejectsReasoning,
} from './llm/opencode/errors'
import { filterOllamaGenerationModels } from "./llm/ollamaGenerationModels"
import { isProviderErrorProse } from "./llm/streamFallbackEngine"
import {
  runStreamingVisionFallback,
  DEFAULT_VISION_FALLBACK_CONFIG,
  type VisionStreamProvider,
  type VisionHealthEntry,
  type VisionFallbackConfig,
} from "./llm/visionStreamFallback"
import {
  runStreamingTextFallback,
  orderTextByHealth,
  DEFAULT_TEXT_FALLBACK_CONFIG,
  type TextStreamProvider,
} from "./llm/textStreamFallback"
import { isPermanentKeyError, PROVIDERS_EXHAUSTED_CODE } from "./llm/providerErrorClassifier"
import { guardProviderOpen, ProviderCircuitBreaker, sdkRetryOptions, TurnCallBudget } from "./llm/providerCallBudget"
import { telemetryService } from "./services/telemetry/TelemetryService"
import {
  ollamaVisionFromShow,
  resolveOllamaVision,
  customProviderSupportsVision,
  customProviderIsLocal,
  isLegacyRemoteOllamaVisionName,
} from "./llm/visionCapability"
import { assertProviderDataScopes, getDeniedDataScopes, routeWithScopeFallback, ProviderRouter, DOCUMENT_GROUNDING_SCOPE_DENIED_MESSAGE, isProviderFamilyDisabled, ProviderDisabledError, type ProviderDataScope, type ProviderDataScopePolicy } from "./llm/ProviderRouter"
// Outbound-scope vocabulary shared with Context Intelligence V3. ONE mapping of
// SourceType → privacy toggle: a second copy here is how the two layers would
// drift into disagreeing about what a `<evidence source_type="RESUME">` block is.
import type { PromptAssemblyResult } from "./premium/contracts"
import { applyEnvScopeDenials, sourceTypesForScopes, dataScopeForSourceType, dataScopesForEvidenceMarkup, scopeLabels, DENY_PROVIDER_SCOPES_ENV } from "./context-intelligence/policies/provider-scope-policy"
// Premium Profile Intelligence blocks (F-BND-04 / A5 D7, 2026-11-13). The
// legacy scope regexes key on `<candidate_` / `<user_context`; these premium
// blocks (the target job, salary estimate, company dossier, pivots, mock hints,
// culture map, negotiation state, the résumé JIT request) matched nothing, so a
// "Profile & history" denial sent them anyway. All are derived from the
// user's profile, so all are `profile_history`.
const PREMIUM_PROFILE_BLOCK_RE = /<(?:target_job|target_job_context|salary_intelligence|company_research|gap_pivot_scripts|mock_question_hint|culture_alignment|live_negotiation_state|profile_jit_evidence_request)\b/i;
const PREMIUM_PROFILE_BLOCK_STRIP_RE = /<(target_job|target_job_context|salary_intelligence|company_research|gap_pivot_scripts|mock_question_hint|culture_alignment|live_negotiation_state|profile_jit_evidence_request)\b[\s\S]*?<\/\1>\s*/gi;
// Screen-understanding enforcement (private_vision / vision_only). Lives in
// LLMHelper so EVERY screenshot-bearing path is covered, not the one IPC
// handler that used to read the enum.
import { resolveVisionPolicy, readScreenUnderstandingMode, isLocalVisionProvider, VisionPolicyError, PRIVATE_VISION_NO_LOCAL_MESSAGE } from "./llm/visionPolicy"
// D1 (PROFILE_INTELLIGENCE_RESEARCH_AND_REDESIGN.md §15 R1): make the routing
// decision authoritative at this central execution choke-point.
import { profileInterceptAllowedByRoute, modeAnswerType, type StreamRouteOptions } from "./llm/streamContextPolicy"
import type { ActiveModeDocumentGroundingInfo } from "./services/ModesManager"
import type { TranscriptTurn } from "./llm/transcriptCleaner"
import { applyCurlVariables, getByPath, injectImageIntoMessages, flattenStructuredJsonAnswer, blockedInfrastructureHost } from './utils/curlUtils';
import { getImageOptimizer } from './services/screen/ImageOptimizer';
import { isPhoneImagePath, visionImageEdge } from './utils/phoneImage';
import { NATIVELY_API_JPEG, isPngOrJpeg, preparedJpeg } from './services/screen/preparedJpeg';
import curl2Json from "@bany/curl-to-json";
import { CustomProvider, CurlProvider } from './services/CredentialsManager';
import { TRIAL_SENTINEL_KEY } from './config/constants';
import { emitNativelyPlanLimit, nativelyLimitErrorMessage } from './llm/nativelyPlanLimitEvents';
import { NativelyQuotaBlock } from './llm/nativelyQuotaBlock';
import { interactiveSeedFor } from './llm/interactiveSeed';
import { GeminiStreamCutError, isGeminiSdkStreamCut } from './llm/geminiStreamCut';
import axios from 'axios';
import { createProviderRateLimiters, RateLimiter } from './services/RateLimiter';
import { chatGptCompatibleModel, CodexCliConfig, CodexCliService, codexSignedOutMessage, DEFAULT_CODEX_CLI_CONFIG, getCodexAuthStatus } from './services/CodexCliService';
import { AntigravityService } from './services/AntigravityService';
import { GROQ_PRIMARY_MODEL, groqFallbackFor, isGroqModelGone, groqReasoningParams } from './llm/groqModels';
import { DirectAssistError } from './direct-assist/errors';
import { DIRECT_ASSIST_CURRENT_TURN_SPEECH_MARKER, NATIVELY_API_MESSAGE_CHAR_CAP } from './direct-assist/requestBuilder';
import { DIRECT_ASSIST_LADDER_INELIGIBLE_PROVIDERS } from './direct-assist/types';
import type {
  DirectAssistDispatchRequest,
  DirectAssistProvider,
  DirectAssistRung,
  DirectAssistSelection,
} from './direct-assist/types';
const NATIVELY_API_URL = nativelyApiBase();

function nowMs(): number {
  try {
    const p = (globalThis as any).performance;
    if (p && typeof p.now === 'function') return p.now();
  } catch { /* ignore */ }
  return Date.now();
}

function makeRequestId(prefix = 'nat'): string {
  try { return `${prefix}_${randomUUID()}`; }
  catch { return `${prefix}_${Date.now()}_${Math.random().toString(16).slice(2)}`; }
}

function summarizeFetchError(err: any): Record<string, unknown> {
  return {
    name: err?.name,
    message: err?.message ?? String(err),
    code: err?.code,
    causeName: err?.cause?.name,
    causeCode: err?.cause?.code,
    causeMessage: err?.cause?.message,
  };
}

function formatFetchError(err: any): string {
  const s = summarizeFetchError(err);
  return Object.entries(s)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `${k}=${String(v)}`)
    .join(' ');
}

interface OllamaResponse {
  response: string
  done: boolean
}

// Model constants for Gemini (priority: flash-lite → flash → pro)
const GEMINI_FLASH_MODEL = "gemini-3.8-flash"
const GEMINI_FLASH_LITE_MODEL = "gemini-3.1-flash-lite"
const GEMINI_PRO_MODEL = "gemini-3.1-pro-preview"

// NOTE: tail-latency hedging (racing flash against flash-lite) has been removed
// from BOTH the vision and the direct-Gemini text paths. Both now run a strict
// serial Gemini cascade (flash-lite → flash → pro) — flash-lite leads, flash and
// pro are pure pre-first-token fallbacks. The former VISION_HEDGE_ENABLED /
// TEXT_HEDGE_ENABLED / GEMINI_TEXT_HEDGE_CONFIG knobs were removed.
// Groq retired every Llama id it hosted: `llama-3.3-70b-versatile` shut down
// 2026-08-16 and `meta-llama/llama-4-scout-17b-16e-instruct` on 2026-07-17.
// `qwen/qwen3.8-27b` (successor to qwen3.6-27b, itself shut down 2026-09-14) is
// the model for BOTH paths — it is the only model
// left in Groq's catalogue that accepts image input, so text and vision share
// one id. The user's pick in the model selector still wins; these are only the
// baseline used when nothing is chosen and by the Fast Text / emergency paths.
//
// The id is PREVIEW tier, so the text paths ladder down to a production-tier
// model when it is retired — see electron/llm/groqModels.ts. Vision does not
// ladder: if this id goes, Groq hosts nothing that accepts an image, and the
// vision chain is meant to fall through to another provider.
const GROQ_MODEL = GROQ_PRIMARY_MODEL
import { GROQ_VISION_MODEL, isRetiredModelId as isRetiredGroqModelId } from './llm/groqModels'
import { DEEPSEEK_DEFAULT_MODEL, deepseekWireModel, isDeepseekModelId } from './llm/deepseekModels'
import { isOpenAiModelId } from './llm/openaiModels'
import {
  AGENTROUTER_DEFAULT_MODEL,
  AGENTROUTER_JUDGE_MODEL,
  agentRouterError,
  agentRouterProtocolFor,
  agentRouterReasoningEffort,
  agentRouterWireModel,
  isAgentRouterClaudeWireModel,
  isAgentRouterModelId,
  pickAgentRouterModel,
} from './llm/agentRouter'
import { createAgentRouterClients } from './llm/agentRouterClients'
import { stripLeadingReasoningBlock } from './llm/reasoningTagFilter'
import { describeNinerouterFailure, NINEROUTER_EMPTY_ANSWER } from './llm/ninerouterErrors'
import { renderUserInstructionSystemLayer } from './llm/userInstructionContract'
// Groq rejects a request carrying more than 5 images. Every other vision
// provider here takes as many as we send, so the cap lives on the Groq path.
const GROQ_VISION_MAX_IMAGES = 5
// How long the vision chain waits for a cold Ollama vision-model probe before
// seating the other providers without it, and how long an empty result is
// trusted. The probe itself can take 5s per request against a hung daemon.
const OLLAMA_VISION_CHAIN_PROBE_BUDGET_MS = 1500
const OLLAMA_VISION_NEGATIVE_TTL_MS = 30_000
// "Keep screenshots on this device" waits for this answer before it can answer
// at all, so it gets longer than the cloud chain's 1.5 s (the old check allowed
// 10 s). A daemon slower than this still fills the cache for the next turn.
const OLLAMA_LOCAL_VISION_PROBE_BUDGET_MS = 5_000
// How long a screenshot turn waits for the on-the-spot image test (see
// testSelectedVisionNow). The background test has 45 s; a person waiting for
// an answer does not. A test that is not done by then counts as "not known".
const VISION_INLINE_TEST_BUDGET_MS = 10_000
const OPENAI_MODEL = "gpt-5.4"
const CLAUDE_MODEL = "claude-sonnet-4-6"
// Auto Answer judge on the OpenAI rung — chosen by MEASUREMENT, not by size.
// Scored with judgeEval.mjs on the 146 labeled real-meeting candidates (19 asks),
// two runs each, JSON mode, 2026-09-22:
//   gpt-5.5       none  recall 14/19 14/19  false fires 0  p50 1.4 s  worst p90 2.1 s
//   gpt-5.6-luna  low   recall 12/19 13/19  false fires 0  p50 2.0 s  worst p90 3.7 s  ← the old path
//   gpt-5.4       none  recall 11/19 11/19  false fires 0  p50 1.4 s  worst p90 2.3 s
//   gpt-5.4-mini  none  recall  9/19  6/19  false fires 1  p50 1.2 s  worst p90 2.5 s
// The small tiers are faster but miss real asks; gpt-5.5 is both faster AND more
// accurate than the chat-model fallback it replaces. Re-run the eval before
// changing this.
// Sub-deadline for the fast rung inside the judge's 2500 ms budget.
//
// Measured 2026-09-24 against gemini-3.1-flash-lite on the REAL capped judge
// prompt (~3039 tokens), thinking minimal, 7 runs:
//   1085, 1104, 1119, 1419, 1722, 2096, 2213 ms   (median 1419)
// The earlier 1200 ms was set from a 60-token synthetic call and would have
// timed out 4 of those 7 — spending the latency and then falling through
// anyway, which is worse than not having the rung.
//
// 1800 ms covers the median and most of the spread while leaving ~700 ms of the
// judge budget for the ladder beneath. The variance here is real and the deeper
// lever is prompt size: JUDGE_PROMPT_RULES alone is 7420 chars of the ~12.2k
// total, so trimming the boilerplate would buy more than any timeout tuning.
/**
 * A non-streaming Natively answer that may be long (chatWithGemini: the
 * follow-up email, the suggestion path). The server lets a JSON DeepSeek
 * answer run up to 30 s (natively-api DEEPSEEK_JSON_CAP_MS) so a long one is
 * not thrown away; generateWithNatively's 8 s default hung up first. Live,
 * 10-12 Nov: 180 requests in 50 h cancelled at 7.8-7.9 s while DeepSeek was
 * still writing (body read aborted), paid for and lost; a Natively-only user
 * has no other provider for chatWithGemini to fall back to.
 */
export const NATIVELY_LONG_TEXT_TIMEOUT_MS = 30_000
const FAST_MODEL_JUDGE_RUNG_TIMEOUT_MS = 1800
/** OpenRouter's judge model: the small tier Natively's decision route also runs. */
export const OPENROUTER_JUDGE_MODEL = 'openrouter/google/gemini-3.1-flash-lite'
/** The judge's LAST model rung (the gateway, else Natively) may use most of the controller's 2.5 s. */
const LAST_JUDGE_RUNG_TIMEOUT_MS = 2300
/**
 * How long the Auto Answer judge skips one of the user's own keys after the
 * provider refused it for good (invalid key, no credits: isPermanentKeyError).
 * Live 2026-12-02: an invalid Gemini key and an OpenAI key with no credits
 * cost ~3.5 s on EVERY question (the OpenAI SDK retries a 429 twice), so the
 * 1.9 s judge deadline passed before the Natively rung was reached. Not for the
 * session: credits can be added without re-entering the key.
 */
export const JUDGE_DEAD_KEY_SKIP_MS = 10 * 60_000
/** The judge's own-key rungs, as judgeDeadKeys names them. */
export type JudgeKeyRung = 'gemini' | 'groq' | 'openai' | 'deepseek' | 'claude'
const JUDGE_KEY_RUNGS = Object.freeze(['gemini', 'groq', 'openai', 'deepseek', 'claude'] as const)
/** A refused key out of credit (billing / quota / 402), else refused as a key. Only called on isPermanentKeyError. */
export function ownKeyRefusalReason(err: unknown): 'no_credit' | 'invalid' {
  const status = Number((err as { status?: unknown })?.status);
  const msg = String((err as { message?: unknown })?.message ?? err ?? '').toLowerCase();
  return status === 402 || /billing|insufficient[_ ]?(?:credit|quota|funds|balance)|no credits?|out of credits?|payment required|\b402\b|exceeded your current quota/.test(msg)
    ? 'no_credit' : 'invalid';
}
/**
 * First-token budgets for the Gemini TEXT cascade, per rung.
 *
 * The cascade used one flat 2.5 s (DEFAULT_TEXT_FALLBACK_CONFIG) for every rung.
 * Measured 2026-09-26, streaming, on a live-sized answer prompt (13k-char system
 * instruction + 4k-char transcript), at the thinking level each model is sent:
 *   gemini-3.1-flash-lite (minimal)  1.0-1.5 s
 *   gemini-3.8-flash (low; it 400s on minimal) 1.9-2.4 s — the app's DEFAULT
 *   gemini-3.1-pro (low)              5.1-5.7 s
 * So the default model missed 2.5 s often enough that a live Auto Answer took
 * 13 s: Flash timed out twice, Pro (which can NEVER answer in 2.5 s) twice,
 * then the turn fell through to the Natively key — and a Gemini-only user got
 * no answer at all. Budgets are ~2× the measured first token.
 */
export const GEMINI_TEXT_TTFT_MS = Object.freeze({ flashLite: 2_500, flash: 5_000, pro: 10_000 })
// Ceiling for a fast call made with no caller signal (the preferFast callers).
const FAST_MODEL_DEFAULT_TIMEOUT_MS = 8000
// Codex's measured first token was 1.7-2.0 s (gpt-5.5, 2026-09-11). gpt-5.6-luna,
// the default since gpt-5.5 was refused (see DEFAULT_CODEX_CLI_CONFIG), measured
// 0.9-1.1 s on a one-line prompt; a real answer prompt is far longer. A fast rung with a smaller budget cannot be
// met on Codex — the judge rung (1.8 s) and the query rewrite (1.5 s) would
// spend their whole budget and then fall through anyway — so a Codex
// Background Model skips them and they run their own ladders at once.
const CODEX_FAST_MIN_BUDGET_MS = 3000
// 'natively' is an Auto candidate only (its server fast tier). It is never a
// Background Model: resolveFastModelFamily() does not return it, so the picker
// cannot offer it and callFastModel never sees it.
type FastModelFamily = 'openai' | 'groq' | 'gemini' | 'deepseek' | 'claude' | 'codex' | 'natively'
  | 'openrouter' | 'litellm' | 'nvidia_nim' | 'ninerouter' | 'fluxion' | 'agentrouter' | 'opencode'
// Background Model families on an endpoint the user supplies — the same set
// activeModelIsUserEndpoint() names for an Active Model.
const FAST_PICK_USER_ENDPOINT_FAMILIES: ReadonlySet<FastModelFamily> = new Set(['litellm', 'nvidia_nim', 'openrouter', 'fluxion', 'ninerouter', 'agentrouter', 'opencode'])
/** Per-call overrides for streamWithAgentRouter (the fast-model seam's small cap and temperature 0). */
type AgentRouterCallOptions = { maxTokens?: number; temperature?: number }
const OPENAI_JUDGE_MODEL = "gpt-5.5"
const CLAUDE_JUDGE_MODEL = "claude-haiku-4-5"
// DEEPSEEK_MODEL keeps main's centralised id, NOT the "deepseek-v4-flash"
// literal this commit carried: v4-flash is a RETIRED alias and deepseek-flash
// is what DeepSeek serves today (llm/deepseekModels.ts). Taking the literal
// would silently revert main's fix.
const DEEPSEEK_MODEL = DEEPSEEK_DEFAULT_MODEL
// Fast Response Mode on Auto (2026-09-26): the candidates it can answer on,
// so no particular provider is required. Every id is the one this file already
// runs as that vendor's quick call; 'codex-cli' resolves to the Codex default
// and 'natively' is the server's fast tier. The ORDER is only the cold start:
// once this user's own samples exist, autoFastRanking re-sorts by them. Shipped
// order, fastest first: Groq sub-second; DeepSeek Flash 0.55s and Gemini
// Flash-Lite ~1.1s first token (live, 2026-09-26); Natively's fast tier is
// Flash-Lite behind a server hop; GPT-5.5 p50 1.4s (judge eval above); Codex
// 1.7-2.0s; Claude Haiku unmeasured, so last.
const AUTO_FAST_TIERS: ReadonlyArray<{ family: FastModelFamily; model: string }> = [
  { family: 'groq', model: GROQ_MODEL },
  { family: 'deepseek', model: DEEPSEEK_MODEL },
  { family: 'gemini', model: GEMINI_FLASH_LITE_MODEL },
  { family: 'natively', model: 'natively' },
  { family: 'openai', model: OPENAI_JUDGE_MODEL },
  { family: 'codex', model: 'codex-cli' },
  { family: 'claude', model: CLAUDE_JUDGE_MODEL },
]
// How long Auto's ranked order is frozen, so the order does not churn with every
// sample. One turn's own reads are held together by its FastTurn record instead
// (textTurn): a freeze can expire mid-turn, a record cannot.
const AUTO_FAST_ORDER_TTL_MS = 30_000
// A fast pick that failed before its first token steps aside this long, so the
// following turns go to (and are timed for) whoever answers instead.
const FAST_PICK_COOLDOWN_MS = 90_000
// Share of the pick's route budget it gets to say its first word. A pick that
// stalls past it is abandoned INSIDE the turn and the fallback answers; the
// outer deadline would instead abort the whole turn, which looks like a user
// cancel and teaches nothing. Healthy fast models answer far inside it.
const FAST_PICK_FIRST_TOKEN_SHARE = 0.5
/** A fast pick that stalled or ended silent — a failure to fall back from, never a cancel. */
class FastPickFailure extends Error {
  constructor(public readonly kind: 'stall' | 'empty', message: string) {
    super(message);
    this.name = 'FastPickFailure';
  }
}
type FastPick = { modelId: string; family: FastModelFamily; auto: boolean }
/**
 * One answer's Fast Response decision, keyed by the answer's abort signal (see
 * LLMHelper.textTurn). The caller reads its deadline, latency key and profile
 * identity BEFORE the answer is dispatched, and those reads and the dispatch
 * must name the same model: re-resolving at each read let a 30s order refresh
 * or another turn's failure in between hand the answer to a different model
 * than the one it was timed and filed for.
 */
interface FastTurn {
  /** Whose helper resolves the pick — a view never resolves one itself. */
  owner: LLMHelper
  /** Resolved once, at the first read or at dispatch, whichever comes first. */
  pick?: FastPick | null
  /** The first dispatch on this signal has claimed the record; later ones pick fresh. */
  dispatched?: boolean
  /** Who answered: the pick, the pick failed and the fallback rescued the turn, or no pick applied. */
  answered?: 'pick' | 'rescued' | 'active'
  /** The dispatch saw no image — a screenshot a privacy setting dropped makes a text turn. */
  textOnly?: boolean
}
const DEEPSEEK_BASE_URL = "https://api.deepseek.com"
// DeepSeek's chat API THINKS BY DEFAULT: `thinking.type` defaults to `enabled`
// (reasoning_effort `high`), and in streaming the reasoning arrives in
// `delta.reasoning_content` BEFORE the first `delta.content` token
// (api-docs.deepseek.com/api/create-chat-completion). Every reader here takes
// only `delta.content`, so a request without this field waits out the whole
// hidden chain of thought before the overlay shows a word. The post-meeting
// summary server has always sent it (benchmark/reports/REPORT.md: a probe that
// dropped it returned reasoning_tokens 106 on a tiny prompt, the production
// body 0); the interactive paths never did. A spread, not an inline literal:
// the OpenAI SDK's request type has no `thinking` field.
const DEEPSEEK_NO_THINKING = { thinking: { type: 'disabled' as const } }
const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1"
// Optional on OpenRouter's side, and purely for their public leaderboards —
// they are NOT auth and carry nothing about the user. Sent as constants so a
// request can never leak a real page URL or document title from the overlay.
const OPENROUTER_ATTRIBUTION_HEADERS = {
  "HTTP-Referer": "https://natively.software",
  "X-OpenRouter-Title": "Natively",
}
// Fluxion AI is an aggregator gateway that speaks BOTH wire protocols, and the
// one it accepts is fixed by the group the user's key belongs to — a property
// the key itself does not expose. Hence two base URLs and a user-chosen
// protocol rather than a single client:
//   openai    → POST {base}/chat/completions   (Authorization: Bearer)
//   anthropic → POST {base}/v1/messages        (x-api-key, set by the SDK)
// The Anthropic base URL deliberately has NO /v1: the Anthropic SDK appends
// `/v1/messages` itself, exactly as Fluxion's own Claude Code instructions say.
//
// CONFORMANCE CHECKED against the published docs 2026-09-19, by capturing what
// both SDKs actually put on the wire: OpenAI -> POST /v1/chat/completions with
// `Authorization: Bearer`; Anthropic -> POST /v1/messages with `x-api-key` and
// `anthropic-version: 2023-06-01` (the exact value the docs' curl example
// shows). No `/v1/v1` duplication — the mistake the Help Center warns about
// twice — and neither client sends the other's auth header.
//
// The docs ALSO describe a `https://fluxionai.world/vip/v1` base for "all-model"
// group keys. We deliberately do not implement it: probed 2026-09-19,
// /vip/v1/responses (the only /vip path the docs actually cite) and
// /vip/v1/{chat/completions,messages,models} ALL return the site's SPA HTML
// shell with `text/html`, i.e. they are not API routes at all, while the plain
// /v1 equivalents return real JSON. Supporting /vip/v1 would have meant
// implementing a dead route.
const FLUXION_OPENAI_BASE_URL = "https://fluxionai.world/v1"
const FLUXION_ANTHROPIC_BASE_URL = "https://fluxionai.world"
const NVIDIA_NIM_BASE_URL = "https://integrate.api.nvidia.com/v1"
// Requested ceiling; see createNvidiaNimCompletion for why it is a request and
// not a guarantee (NVIDIA exposes no per-model output budget to look up).
const NVIDIA_NIM_MAX_OUTPUT_TOKENS = 8192
// DeepSeek's own ceiling, MEASURED 2026-09-30: api.deepseek.com answers a
// larger max_tokens with 400 "the valid range of max_tokens is [1, 393216]"
// (the pricing page's "MAXIMUM: 384K"). It was 8192 — V3-era, uncommented —
// which cut a long coding answer off at exactly 8,192 tokens. What is sent is
// this capped by the app's shared ceiling (getDeepseekMaxOutput).
const DEEPSEEK_MAX_OUTPUT_TOKENS = 393216
// LiteLLM fronts arbitrary upstream models with widely varying output ceilings.
// Resolution order per request: (1) user manual override from Settings,
// (2) per-model budget auto-discovered from the proxy's /model/info
// (max_output_tokens, the standard LiteLLM model-registry value),
// (3) this default. All clamped to MIN/MAX.
const LITELLM_DEFAULT_MAX_OUTPUT_TOKENS = 8192
const LITELLM_MAX_TOKENS_MIN = 256
const LITELLM_MAX_TOKENS_MAX = 1048576 // 1M — Gemini-class ceilings exist behind proxies
// /model/info budgets are cached this long; the proxy's model list rarely churns.
const LITELLM_MODEL_INFO_TTL_MS = 5 * 60_000
// 9Router answers budgets AND context windows on /v1/models itself, so
// unlike LiteLLM there is no second /model/info round-trip: these are only
// the clamp and the fallback for a model its catalogue does not describe.
// The default deliberately mirrors 9Router's own DEFAULT_CAPABILITIES
// (open-sse/providers/capabilities.js, maxOutput 64000), so an undescribed
// model is treated the way 9Router itself would treat it rather than the way
// a different proxy would.
const NINEROUTER_DEFAULT_MAX_OUTPUT_TOKENS = 64000
const NINEROUTER_MAX_TOKENS_MIN = 256
const NINEROUTER_MAX_TOKENS_MAX = 1048576
const NINEROUTER_MODELS_TTL_MS = 5 * 60_000
// OpenRouter's "which models read images" catalogue (2026-10-01): fresh for a
// day; after a failed fetch, no retry for 10 minutes however often the user
// switches models.
const OPENROUTER_VISION_TTL_MS = 24 * 60 * 60 * 1000
const OPENROUTER_VISION_RETRY_MS = 10 * 60 * 1000
// Mirrors NINEROUTER_THINKING_LEVELS in src/utils/modelUtils.ts. electron/
// never imports from src/, so the list is restated; the settings dropdown
// and this validator have to agree or a picked level is silently dropped.
// The UNION of 9Router's per-format level sets (FORMAT_LEVELS in
// open-sse/providers/thinkingLevels.js). Mirrors NINEROUTER_THINKING_LEVELS
// in src/utils/modelUtils.ts — electron/ never imports from src/, so the
// list is restated, and a test pins the two together. A level the picker
// offers and this validator drops would be a silent no-op.
/** Sent when the user has expressed no preference. See ninerouterThinkingParam. */
const NINEROUTER_DEFAULT_THINKING = 'none'
const NINEROUTER_THINKING_LEVELS: readonly string[] = [
  'none', 'minimal', 'thinking', 'low', 'medium', 'high', 'xhigh', 'max',
]
/** The SDK's own reasoning_effort type, widened to admit 9Router's 'none'. */
type ReasoningEffortValue = NonNullable<OpenAI.ChatCompletionCreateParams['reasoning_effort']> | 'none'
const MAX_OUTPUT_TOKENS = 65536
/** How long a failed notes rung waits behind Natively (generateMeetingSummary). */
const NOTES_RUNG_FAILURE_MEMORY_MS = 10 * 60_000
/**
 * Transcript tokens per extraction call when the user's own capable model
 * writes the notes (notesChunkTargetTokens), behind the meetingNotesLargeChunks
 * flag. Twice the standard chunk: half the extraction calls on a long meeting.
 */
export const NOTES_OWN_MODEL_CHUNK_TOKENS = 6000
/** How long an answer spare that failed waits behind the healthy ones. */
const SPARE_FAILURE_DEMOTE_MS = 5 * 60_000
/**
 * Whether a notes rung's failure says the PROVIDER is failing: not a timeout
 * (often just a caller's short budget), not a cancel, and not a Settings or
 * privacy refusal. An empty answer (no error) counts: the model returned
 * nothing usable.
 */
function isNotesProviderFailure(e: unknown): boolean {
  if (e === undefined || e === null) return true;
  const err = e as { name?: string; message?: string };
  if (err.name === 'AbortError' || err.name === 'ProviderDisabledError' || err.name === 'ProviderScopeDenied') return false;
  if (e instanceof ProviderDisabledError) return false;
  return !/timed out|timeout|aborted/i.test(err.message || '');
}
const CLAUDE_MAX_OUTPUT_TOKENS = 64000

// ── Interactive-path connect timeout (REPORT_TO_CHATGPT §21 L1) ──────────────
// The Natively SSE connect phase previously used a 10s ceiling. For the live
// answer path that is far too long: a healthy connect is sub-second, and a
// stalled connect should fail over fast. 4s leaves headroom for a transient
// Railway DNS hiccup (the in-fetch DNS retry adds ~1s) while removing the 10s
// tail. The TTFT race (textStreamFallback) handles the separate case of a fast
// connect that then prefills slowly. Override per-call for non-interactive use.
const INTERACTIVE_CONNECT_TIMEOUT_MS = 4_000;

// Direct Assist connect budgets. The 4s ceiling above is calibrated for the
// LIVE path, where a connect that stalls is HANDED OFF — the ladder tries the
// next provider. Direct Assist has no retry, no model ladder and no
// cross-provider failover by design, so a deadline that fires there is a
// user-visible hard failure with nothing behind it.
//
// Measured on the shipping default (`natively`, auto-selected by
// CredentialsManager.setNativelyApiKey for anyone who has not deliberately
// picked another model): text time-to-first-byte 1.2-2.0s, but a vision
// request carrying a compressed screenshot lands at 2.1-4.0s — straddling the
// 4s line, so screenshot answers failed intermittently with CONNECT_TIMEOUT
// (one measured success cleared it by 6ms). These budgets stay inside
// DEFAULT_DIRECT_ASSIST_STREAM_IDLE_TIMEOUT_MS (45s) so a genuinely dead
// connection still ends promptly with a specific error.
const DIRECT_ASSIST_CONNECT_TIMEOUT_MS = 15_000;
const DIRECT_ASSIST_VISION_CONNECT_TIMEOUT_MS = 30_000;

// Live screenshot turns on the Natively API (2026-11-26). The API writes its
// SSE headers together with the first token, so INTERACTIVE_CONNECT_TIMEOUT_MS
// on this request measures image upload + the vision model's first token, not
// a connect: 2.1-4.0s measured, and over 4s often enough that the 4s timer
// killed a healthy request, the retry was killed the same way, and 8s of the
// 13s turn were gone with no answer. The request is no longer killed at 4s.
// If it has not produced a token by NATIVELY_VISION_HEDGE_MS, an identical
// request starts beside it and whichever answers first is shown; the other is
// cancelled. A request that fails outright starts the copy at once. The copy
// replaces the old second attempt, so a turn still sends at most two.
const NATIVELY_VISION_HEDGE_MS = 4_000;
// With a working spare provider behind it, the pair is given up at 9s so the
// spare still has ~4s of the 13s turn (LIVE_TOTAL_HARD_TIMEOUT_MS). With no
// spare, the turn's own ceiling is the only limit.
const NATIVELY_VISION_TTFT_WITH_SPARE_MS = 9_000;

// First-useful-token budget for the Natively gateway on the TEXT path. Larger than
// the shared 2.5s text default because the gateway's server-side fallback chain can
// land on MiniMax (first token 3.3-7.7s); a 2.5s cap aborts it before it speaks.
// 8s == LIVE_TOTAL_HARD_TIMEOUT_MS (the outer live-deadline ceiling), so this inner
// per-provider gate never fires before the single source-of-truth deadline. See the
// natively text-provider registration for the full rationale.
const NATIVELY_TEXT_TTFT_MS = 8_000;
/**
 * The smallest window in which a spare rung is worth opening at all. Below it
 * the rung is dropped: a request that cannot reach first token before the
 * caller's deadline still costs the user money and the provider a slot.
 *
 * WHERE THE NUMBER COMES FROM. It is not a measurement and deliberately not
 * adaptive. The only spare that declares a need is natively at
 * NATIVELY_TEXT_TTFT_MS (8000), so this is ~37% of the one figure the codebase
 * actually asserts about a spare — enough that a fast rung can land, low enough
 * that it does not itself become the reason a rung is dropped.
 *
 * Deriving it per-rung from observed latency was considered and REJECTED: the
 * only per-rung statistic here is textHealth's ttftEma, which is populated on
 * SUCCESS only. A spare that has never won has no EMA, so the measured path
 * would apply precisely where it is least needed — and a rung whose thin slice
 * made it time out would raise its own floor, drop itself from fitting, and
 * never be measured again. A rung's own history must not decide whether the
 * rung is ever tried.
 *
 * What makes the bare number safe is the invariant, not the value: the fitted
 * chain never exceeds the route ceiling, and a turn whose spares are all
 * dropped falls back to the whole budget plus a hedge. Both are swept across
 * the entire reachable latency range in LiveDeadlineRouteTable2026_09_06.
 */
const MIN_USEFUL_RUNG_MS = 3_000;

// ── Deterministic sampling for interview/coding answers (REPORT §22 D1) ──────
// The text streaming methods previously used scattered temperatures (0.3/0.4/
// 0.7/1.0) and no seed, so the same question produced structurally different
// answers across turns and across the fallback chain. Canonicalize the
// INTERACTIVE TEXT path to one very-low temperature + a fixed seed (where the
// provider supports it). Structure is separately guaranteed by the
// deterministic scaffold/validator (Phase 7/8); this removes needless
// run-to-run variance and keeps the race winner's STYLE consistent with the
// primary. Vision/multimodal temps are left untouched.
const INTERACTIVE_TEMPERATURE = 0.2; // "very low" per report; avoids degenerate-0 loops some models show
// Fixed seed where the SDK supports it (Groq/DeepSeek; Gemini via config), as
// interactiveSeedFor's BASE: an identical prompt sent again within minutes (a
// retry after a hang or an empty answer) gets the next seed, so one prompt
// that makes a model hang cannot hang on every retry. NOT sent to OpenAI:
// reasoning models (gpt-5/o-series) reject non-default seed/temperature with a 400.

// Canned-fallback phrases that mean the model gave up entirely, not phrases
// that might legitimately appear inside a real answer. Matched only when the
// ENTIRE (trimmed, punctuation-stripped) response consists of one of these —
// never as a substring — so honest answers like "I don't know his exact title,
// but he's on the platform team" survive processResponse()/generateSummary().
const CANNED_FALLBACK_PHRASES = [
  "i'm not sure",
  "it depends",
  "i can't answer",
  "i don't know",
];
function isCannedFallbackPhrase(text: string): boolean {
  // Strip trailing/leading punctuation and whitespace so "I'm not sure." and
  // "I'm not sure!" still match, but a longer sentence built around the same
  // phrase does not.
  const normalized = text.trim().toLowerCase().replace(/^[\s"'.!?]+|[\s"'.!?]+$/g, '');
  return CANNED_FALLBACK_PHRASES.includes(normalized);
}

// ── Gemini thinking budget (THE dominant TTFT lever on Gemini 3.x Flash) ─────
// Measured: gemini-3.6-flash with default (dynamic) thinking spent ~5.3s
// "thinking" BEFORE the first content token on a tiny ~1.3K-token prompt — the
// thinking phase is NOT streamed, so the user just sees a frozen UI for ~5s.
// `thinkingBudget: 0` DISABLES thinking (SDK: "0 is DISABLED"), collapsing TTFT
// to the model's true first-token latency (~0.5s). This is how real-time
// copilots stay fast on Flash. Set to a small positive number to re-enable a
// bounded amount of reasoning if answer quality regresses on hard problems.
// 0 = off, -1 = automatic/dynamic (the slow default we are overriding).
export const INTERACTIVE_THINKING_BUDGET = 0;
// Coding/DSA budget — set to 0 (off) based on a MEASURED 12-problem LeetCode
// sweep on gemini-3.1-flash-lite (4 easy/4 med/4 hard, correctness verified by
// executing the generated code; see THINKING_BUDGET_BENCHMARK.md):
//   budget 0   → 12/12 correct incl. 4/4 HARD, TTFT p50 ~0.55s   ← best
//   budget 512 → 11/12 (a hard miss), TTFT p50 ~0.9s
//   budget 1024→ 11/12,               TTFT p50 ~2.1s
//   dynamic(-1)→ slow (TTFT p50 ~5.4s) — the old default we replaced
// More thinking did NOT add correctness here, cost latency, and occasionally
// made the model reason in prose and skip the code block entirely. So coding
// uses 0 too. Raise this only if a future, genuinely harder problem set shows
// a correctness gain that justifies the TTFT cost.
export const CODING_THINKING_BUDGET = 0;

// Translate the threaded numeric thinking budget + target model into the
// doc-correct Gemini 3.x thinkingConfig. Per the official docs the numeric
// `thinkingBudget` is DEPRECATED in favor of the `thinkingLevel` enum
// (minimal|low|medium|high), and gemini-3.1-pro CANNOT disable thinking — it
// rejects budget:0 / 'minimal' with a 400, so Pro gets 'low' (its floor).
// A budget of 0 (or negative) maps to 'minimal' ONLY on models that accept it;
// a positive budget is preserved verbatim for callers that explicitly want a
// bounded token budget.
// Keep this policy in sync with the server's thinkingConfigForModel() in
// natively-api/lib/flashModelPicker.js.
// Match "pro" as a SEGMENT (not a loose substring) so only real Pro ids hit the
// floor — Pro rejects MINIMAL/budget:0 with a 400.
const PRO_MODEL_RE = /(?:^|[-/])pro(?:[-/]|$)/i;

// `minimal` IS NOT UNIFORMLY SUPPORTED ACROSS THE FLASH TIER. Probed live
// against the Gemini API on 2026-08-14:
//
//   gemini-3.1-flash-lite   minimal → 200    low → 200
//   gemini-3.6-flash        minimal → 200    low → 200
//   gemini-3.7-flash        minimal → 400    low → 200
//   gemini-3.8-flash        minimal → 400    low → 200   (re-probed 2026-09-03)
//                           ("Thinking level MINIMAL is not supported for this
//                            model. Please retry with other thinking level.")
//
// So `minimal` is opt-in PER MODEL ID and `low` — accepted by every flash tier
// and by Pro — is the floor for any other model. The direction matters: sending
// MINIMAL to a model that rejects it is a hard 400 on the interactive stream,
// not a slower answer. This is the client mirror of MINIMAL_THINKING_MODELS in
// natively-api/lib/flashModelPicker.js — add an id only after probing it live.
// Safe as an allow-list because buildThinkingConfig's only call site is the
// Gemini-only streaming path, so it never sees an OpenAI/Claude model id.
const MINIMAL_THINKING_MODELS = new Set<string>([
  'gemini-3.1-flash-lite',
  'gemini-3.6-flash',
]);

export function buildThinkingConfig(model: string | undefined, budget: number): { thinkingLevel: ThinkingLevel } | { thinkingBudget: number } {
  if (typeof model === 'string' && PRO_MODEL_RE.test(model)) return { thinkingLevel: ThinkingLevel.LOW };
  if (budget <= 0) {
    // Unknown/unlisted model → LOW, the universally accepted floor. Falling
    // through to MINIMAL here is what 400s gemini-3.7-flash and gemini-3.8-flash.
    if (typeof model === 'string' && !MINIMAL_THINKING_MODELS.has(model)) {
      return { thinkingLevel: ThinkingLevel.LOW };
    }
    return { thinkingLevel: ThinkingLevel.MINIMAL };
  }
  return { thinkingBudget: budget };
}

// OpenAI reasoning effort for the interactive path. Per the openai-node docs,
// `reasoning_effort` (none|minimal|low|medium|high|xhigh) constrains reasoning,
// but the VALID set differs per model: OpenAI removed `minimal` after the original
// gpt-5 line, so gpt-5.4/5.5 (and o-series) reject it with a 400. We delegate to
// getOpenAiReasoningEffort, which returns the lowest *valid* effort for each family
// to keep TTFT low — the same "kill the hidden default reasoning" lever as Gemini's
// thinkingLevel:minimal — or null for non-reasoning models, in which case the param
// is omitted (e.g. gpt-4*/gpt-3.5, or when the client proxies a non-OpenAI model).
function openaiReasoningParam(model: string): { reasoning_effort: OpenAiReasoningEffort } | {} {
  const effort = getOpenAiReasoningEffort(model);
  return effort ? { reasoning_effort: effort } : {};
}

// Simple prompt for image analysis (not interview copilot - kept separate).
// Security fix (code-review finding, Phase 3, 2026-07-28): this prompt is
// used by debugSolutionWithImages, which feeds
// ProcessingHelper.processScreenshots()'s debug path — the app's PRIMARY
// screenshot-capture "solve"/"debug" hotkey flow, and arguably the single
// most natural attack surface for an image-embedded prompt-injection
// attempt (a crafted on-screen webpage/editor/document). (extractProblemFromImages,
// also listed as a consumer in an earlier version of this comment, has zero
// live callers — confirmed dead code as of this pass; corrected here so a
// future reader doesn't chase a phantom call site.) This bare one-line
// prompt previously composed NONE of CORE_IDENTITY's protections.
// Deliberately does NOT compose the FULL CORE_IDENTITY here — that's a
// large, comprehensive prompt (anti-AI-tells, behavioral-admission
// templates, etc.) meant for full conversational answer surfaces, and its
// <accuracy_admissions> templates (which mandate exact opening sentences)
// would directly conflict with generateRollingScript's sibling strict
// JSON-only contract. Uses IMAGE_TRUST_TRAILER instead — the same
// compact-trailer pattern SECURITY_TRAILER already establishes for short
// prompts that don't compose CORE_IDENTITY (see that constant's own header
// comment in prompts.ts for the full protection list and rationale).
const IMAGE_ANALYSIS_PROMPT = `Analyze concisely. Be direct. No markdown formatting. Return plain text only.

${IMAGE_TRUST_TRAILER}`

/** Per-call routing/budget overrides for the meeting-notes path. Omitted → today's behaviour. */
export type MeetingSummaryCallOpts = {
  /** Routes to the gateway's benchmarked extraction path (larger budget, no MiniMax-M3). */
  purpose?: 'extraction';
  /** Overrides BOTH the Natively inner fetch cap and the outer race. Default 10s. */
  timeoutMs?: number;
};

/** Out-of-band result of one streamChat call. See streamChatWithOutcome. */
export interface StreamOutcome {
  /** True when the turn stopped early and the text is INCOMPLETE. */
  truncated: boolean;
  /** Which guard ended it — telemetry and log wording only. */
  reason?: 'provider_failed_after_first_token' | 'output_cap_reached' | 'output_repetition';
  /** The hidden calculation block the model wrote before its answer, if any
   *  (see llm/calcScratch.ts). Never shown; populated when the stream ends. */
  calcScratch?: string;
}

/**
 * The diagram contract on a system prompt that is about to be replaced, ready
 * to append to its replacement ('' when there is none).
 *
 * The knowledge intercept swaps the whole system prompt for the persona's. A
 * turn that had been told to draw ("draw a timeline of my career", asked from
 * the phone) then kept its <active_design> block in the context and lost the
 * contract that says what to do with it. Plain text match on the contract's
 * own tags: this file must not import the shared .mjs modules statically.
 */
export function carriedDiagramContract(replaced: string | null | undefined): string {
  if (typeof replaced !== 'string') return '';
  const block = /<diagram_contract>[\s\S]*?<\/diagram_contract>/.exec(replaced);
  return block ? `\n\n${block[0]}` : '';
}

/**
 * A Claude reply that ended with no usable answer: a safety decline (stop_reason "refusal", often with no text) or a
 * thinking model that spent every output token before writing any (max_tokens, no text). Both used to come back as ""
 * and count as success. Thrown, so the caller's provider rotation answers instead. Used by the native Claude routes and,
 * since review 2026-12-13, by the relays that speak the Anthropic protocol (AgentRouter, Sidrune), where Claude Opus
 * 5.5 now always thinks first.
 */
export function claudeStopReasonError(route: string, model: string, stopReason: unknown, sawText: boolean): Error | null {
  if (stopReason !== 'refusal' && !(stopReason === 'max_tokens' && !sawText)) return null;
  return Object.assign(new Error(`${route} (${model}) ended with stop_reason ${String(stopReason)}`), { claudeStopReason: stopReason });
}

export class LLMHelper {
  // ── Provider clients ────────────────────────────────────────────────────
  //
  // Each client is stored in a `_`-prefixed field and read through a getter
  // that consults the user's disabled-provider list LIVE.
  //
  // WHY A GETTER AND NOT A CHECK AT EACH BRANCH
  // CredentialsManager documents "…and is never chosen as a routing fallback",
  // but nothing enforced it: `disabledProviders` was honoured only by the model
  // PICKER and by refreshRuntimeDefaultIfUnavailable(). The streaming cascade
  // in _streamChatInner and the vision chain select providers by testing these
  // client fields directly, at ~30 separate branches, so a rate-limited or 503
  // primary fell back onto a provider the user had explicitly switched off —
  // sending it transcript, reference-file context and screenshots. Gating the
  // READ covers every existing branch and every future one by construction;
  // patching 30 conditions would leave the 31st to be found later.
  //
  // The assignment sites are unchanged: each getter has a matching setter.
  private _client: GoogleGenAI | null = null
  private _groqClient: Groq | null = null
  private _openaiClient: OpenAI | null = null
  private _claudeClient: Anthropic | null = null
  // DeepSeek is OpenAI-compatible; reuse the OpenAI SDK with a custom baseURL.
  // Kept as a separate client so credentials/scope/telemetry stay provider-specific.
  private _deepseekClient: OpenAI | null = null
  private _nvidiaNimClient: OpenAI | null = null
  // OpenRouter is OpenAI-compatible. Same pattern as DeepSeek/NVIDIA: OpenAI SDK
  // + custom baseURL, its own client so credentials/scope/telemetry stay
  // provider-specific.
  private _openrouterClient: OpenAI | null = null
  // Fluxion speaks both protocols, so it gets one client per protocol and the
  // user's `fluxionProtocol` setting decides which one a request uses. Exactly
  // one is ever non-null at a time — see setFluxionConfig.
  private _fluxionOpenAIClient: OpenAI | null = null
  private _fluxionAnthropicClient: Anthropic | null = null
  // AgentRouter also speaks both protocols, but chooses PER MODEL rather than
  // per key (agentRouterProtocolFor), so both clients exist whenever a key does
  // — see setAgentRouterApiKey. Both carry the client-identity header.
  private _agentrouterOpenAIClient: OpenAI | null = null
  private _agentrouterAnthropicClient: Anthropic | null = null
  // LiteLLM proxy is OpenAI-compatible (AI gateway fronting 100+ providers).
  // Same pattern as DeepSeek: OpenAI SDK + custom baseURL, separate client so
  // credentials/scope/telemetry stay provider-specific.
  private _litellmClient: OpenAI | null = null
  // 9Router is a self-hosted fallback proxy, OpenAI-compatible on /v1. Same
  // shape as LiteLLM — OpenAI SDK against a user-supplied baseURL — and a
  // separate client for the same reason: credentials, outbound scopes and
  // telemetry stay provider-specific.
  private _ninerouterClient: OpenAI | null = null
  // OpenCode fronts FOUR wire protocols behind one key, so it needs one client
  // per SDK surface: OpenAI (chat.completions AND responses) and Anthropic
  // (messages). Gemini is a raw fetch — see streamOpencodeGenerateContent.
  private _opencodeOpenAIClient: OpenAI | null = null
  private _opencodeAnthropicClient: Anthropic | null = null
  private opencodeApiKey: string | null = null
  // Cold-start metadata: the presets, so a selected preset dispatches even
  // before the first catalogue fetch lands. Replaced wholesale by setOpencodeConfig.
  private opencodeModelMeta: Record<string, OpencodeModelMeta> = opencodePresetMeta()
  /**
   * Whether the saved key has OpenCode Go, as Go's usage endpoint answered it
   * (probeOpencodeGoAccess) — never inferred from a chat error. Set by the
   * catalogue fetch (ipcHandlers) and by a re-read when a route refusal says
   * it may be stale; persisted through the listener; reset with the key. Read
   * through opencodeGoAccessNow(): a bare-prototype harness never runs this.
   */
  private opencodeGoAccess: OpencodeGoAccess = 'unknown'
  private opencodeGoAccessListener: ((access: OpencodeGoAccess, apiKey: string) => void) | null = null
  /** Last usage-endpoint read, so a burst of refused turns asks once, not per turn. */
  private opencodeGoProbe: { key: string; at: number; result: Promise<OpencodeGoAccess>; unknown?: boolean } | null = null
  /**
   * Stable per-process session id for OpenCode's Go tier.
   *
   * Go REQUIRES `x-opencode-session` on every request ("Request is missing
   * x-opencode-session and cannot be routed efficiently", measured live
   * 2026-11-19) and asks clients to identify themselves with their own user
   * agent. One id per process is the documented contract — stable for routing
   * and prompt caching, not per request.
   *
   * Lazy on purpose: a bare-prototype harness never runs field initializers,
   * and an `undefined` header is exactly the 400 this exists to prevent.
   */
  private opencodeSession: string | null = null
  // Per-baseUrl clients. A Go key serves the same model on a different base
  // (`.../inference/go/...`); reusing the primary client would send a Go id to
  // the pay-as-you-go endpoint and answer 402 "Insufficient balance".
  private _opencodeOpenAIClients: Map<string, OpenAI> | undefined
  private _opencodeAnthropicClients: Map<string, Anthropic> | undefined

  private get client(): GoogleGenAI | null { return this.isProviderDisabled('gemini') ? null : this._client }
  private set client(v: GoogleGenAI | null) { this._client = v }
  private get groqClient(): Groq | null { return this.isProviderDisabled('groq') ? null : this._groqClient }
  private set groqClient(v: Groq | null) { this._groqClient = v }
  private get openaiClient(): OpenAI | null { return this.isProviderDisabled('openai') ? null : this._openaiClient }
  private set openaiClient(v: OpenAI | null) { this._openaiClient = v }
  private get claudeClient(): Anthropic | null { return this.isProviderDisabled('claude') ? null : this._claudeClient }
  private set claudeClient(v: Anthropic | null) { this._claudeClient = v }
  private get deepseekClient(): OpenAI | null { return this.isProviderDisabled('deepseek') ? null : this._deepseekClient }
  private set deepseekClient(v: OpenAI | null) { this._deepseekClient = v }
  private get nvidiaNimClient(): OpenAI | null { return this.isProviderDisabled('nvidia_nim') ? null : this._nvidiaNimClient }
  private set nvidiaNimClient(v: OpenAI | null) { this._nvidiaNimClient = v }
  private get openrouterClient(): OpenAI | null { return this.isProviderDisabled('openrouter') ? null : this._openrouterClient }
  private set openrouterClient(v: OpenAI | null) { this._openrouterClient = v }
  // These two getters ARE the disabled-provider guard for Fluxion. PROVIDER_LABEL_FAMILY
  // carries no entry for the gateways (openrouter/litellm/nvidia_nim included), so
  // assertOutboundScopes' backstop never fires for them — returning null here is
  // what actually stops a switched-off Fluxion from being called.
  private get fluxionOpenAIClient(): OpenAI | null { return this.isProviderDisabled('fluxion') ? null : this._fluxionOpenAIClient }
  private set fluxionOpenAIClient(v: OpenAI | null) { this._fluxionOpenAIClient = v }
  private get fluxionAnthropicClient(): Anthropic | null { return this.isProviderDisabled('fluxion') ? null : this._fluxionAnthropicClient }
  private set fluxionAnthropicClient(v: Anthropic | null) { this._fluxionAnthropicClient = v }
  // The disabled-provider guard for AgentRouter, for the reason the Fluxion
  // pair above gives: no gateway has a PROVIDER_LABEL_FAMILY entry, so these
  // getters returning null are what stop a switched-off AgentRouter being called.
  private get agentrouterOpenAIClient(): OpenAI | null { return this.isProviderDisabled('agentrouter') ? null : this._agentrouterOpenAIClient }
  private set agentrouterOpenAIClient(v: OpenAI | null) { this._agentrouterOpenAIClient = v }
  private get agentrouterAnthropicClient(): Anthropic | null { return this.isProviderDisabled('agentrouter') ? null : this._agentrouterAnthropicClient }
  private set agentrouterAnthropicClient(v: Anthropic | null) { this._agentrouterAnthropicClient = v }
  private get litellmClient(): OpenAI | null { return this.isProviderDisabled('litellm') ? null : this._litellmClient }
  private set litellmClient(v: OpenAI | null) { this._litellmClient = v }
  // This getter IS the disabled-provider guard for 9Router, for the reason the
  // Fluxion pair above spells out: PROVIDER_LABEL_FAMILY carries no entry for
  // any gateway, so assertOutboundScopes' backstop never fires here and
  // returning null is what actually stops a switched-off 9Router being called.
  private get ninerouterClient(): OpenAI | null { return this.isProviderDisabled('ninerouter') ? null : this._ninerouterClient }
  private set ninerouterClient(v: OpenAI | null) { this._ninerouterClient = v }
  // These two getters ARE the disabled-provider guard for OpenCode, for the
  // reason the Fluxion pair above spells out: PROVIDER_LABEL_FAMILY's entry is
  // only a backstop, and returning null here is what actually stops a
  // switched-off OpenCode from being called.
  private get opencodeOpenAIClient(): OpenAI | null { return this.isProviderDisabled('opencode') ? null : this._opencodeOpenAIClient }
  private set opencodeOpenAIClient(v: OpenAI | null) { this._opencodeOpenAIClient = v }
  private get opencodeAnthropicClient(): Anthropic | null { return this.isProviderDisabled('opencode') ? null : this._opencodeAnthropicClient }
  private set opencodeAnthropicClient(v: Anthropic | null) { this._opencodeAnthropicClient = v }

  /**
   * The user's switched-off providers, read LIVE on every question.
   * NEVER cached: CredentialsManager is anchored on globalThis (one instance
   * across all 22 bundles that inline it), so this read is the same truth the
   * Settings window wrote, and a toggle applies to the very next answer.
   *
   * Fails OPEN — a credential-store failure must not brick every provider.
   */
  private getDisabledProviderFamilies(): readonly string[] {
    try {
      const { CredentialsManager } = require('./services/CredentialsManager');
      const list = CredentialsManager.getInstance().getDisabledProviders?.();
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  }

  private isProviderDisabled(family: string): boolean {
    return isProviderFamilyDisabled(family, this.getDisabledProviderFamilies());
  }

  /**
   * An automatically chosen AgentRouter model (judge, structured ladder),
   * checked against the fetched catalogue LIVE, like the disabled list above:
   * AgentRouter retires models between releases, and a fixed id that is gone
   * 503s on every call. See pickAgentRouterModel.
   */
  private agentRouterAutoModel(wanted: string): string {
    try {
      const { CredentialsManager } = require('./services/CredentialsManager');
      const rows = CredentialsManager.getInstance().getCloudFetchedModels?.('agentrouter');
      return pickAgentRouterModel(wanted, Array.isArray(rows) ? rows.map((m: any) => m?.id) : []);
    } catch {
      return wanted;
    }
  }

  /** Error text for "nothing left to try", which reads very differently when
   *  the user switched the providers off than when they never added a key. */
  private noProviderAvailableMessage(): string {
    const off = this.getDisabledProviderFamilies();
    if (off.length > 0) {
      return `No AI provider is available: ${off.join(', ')} ${off.length === 1 ? 'is' : 'are'} switched off in `
        + 'Settings > AI Providers. Switch one back on, or add another provider key.';
    }
    return 'No AI provider configured. Please add at least one API key in Settings.';
  }
  private apiKey: string | null = null
  private groqApiKey: string | null = null
  private openaiApiKey: string | null = null
  private claudeApiKey: string | null = null
  private deepseekApiKey: string | null = null
  private nvidiaNimApiKey: string | null = null
  private openrouterApiKey: string | null = null
  // OpenRouter vision catalogue refresh (2026-10-01): single flight, and a short
  // backoff after a failure so model switching never hammers the endpoint.
  private openrouterVisionFetch: Promise<void> | null = null
  private openrouterVisionLastFailureAt = 0
  // The one-time image test (2026-10-01). Off until enableVisionProbing():
  // ProcessingHelper turns it on at startup, so a test or benchmark that builds
  // an LLMHelper never sends a probe by accident.
  private visionProbingEnabled = false
  private visionProbe: VisionProbe | null = null
  private fluxionApiKey: string | null = null
  /** Which wire protocol this key's Fluxion group speaks. Default matches the
   *  GPT/Grok/Gemini/DeepSeek/GLM/Kimi groups; Claude groups need 'anthropic'. */
  private fluxionProtocol: 'openai' | 'anthropic' = 'openai'
  private agentrouterApiKey: string | null = null
  private litellmApiKey: string | null = null
  private litellmBaseURL: string = "http://localhost:4000/v1"
  // Manual output-ceiling override (Settings → LiteLLM Proxy dropdown).
  // null = Auto: resolve per-model from the proxy's /model/info, falling back
  // to LITELLM_DEFAULT_MAX_OUTPUT_TOKENS for unknown models.
  private litellmMaxTokens: number | null = null
  // Per-model output budgets discovered from /model/info (model id → max_output_tokens).
  private litellmModelBudgets: Map<string, number> = new Map()
  private litellmModelBudgetsFetchedAt: number = 0
  private litellmModelBudgetsFetch: Promise<void> | null = null
  private ninerouterApiKey: string | null = null
  // 9Router's own default port. Users who expose it through a Cloudflare
  // tunnel paste that host instead — it is a user endpoint either way.
  private ninerouterBaseURL: string = "http://localhost:20128/v1"
  // Manual output-ceiling override (Settings → 9Router dropdown).
  // null = Auto: resolve per-model from the catalogue.
  private ninerouterMaxTokens: number | null = null
  private ninerouterModelBudgets: Map<string, number> = new Map()
  private ninerouterModelInputCaps: Map<string, number> = new Map()
  /** Wire ids whose catalogue entry reports `capabilities.vision`. EMPTY
   *  means UNKNOWN (never "none") — see ninerouterModelSupportsVision. */
  private ninerouterVisionModels: Set<string> = new Set()
  /** Thinking level for 9Router-routed models, sent as `reasoning_effort`.
   *  'auto' (or unset) sends nothing and leaves the upstream's own choice,
   *  which for some models (Gemini) adapts per prompt and is already fast. */
  private ninerouterThinking: string | null = null
  private ninerouterModelsFetchedAt: number = 0
  private ninerouterModelsFetch: Promise<void> | null = null
  private useOllama: boolean = false
  private ollamaModel: string = ""
  private ollamaUrl: string = "http://127.0.0.1:11434"
  // How long Ollama keeps the model resident in RAM after a request (the
  // `keep_alive` field on /api/chat). Default "30m" so a live session doesn't pay
  // the multi-second cold-load tax on every turn after a short pause (Ollama's own
  // default is 5m). prewarmPromptCache() upgrades this to "-1" (pin indefinitely)
  // once it has warmed the model, and switching away from Ollama unloads it ("0")
  // so a "-1" pin never strands GBs of weights in RAM for an idle provider.
  private ollamaKeepAlive: string | number = "30m";
  // Best vision-capable Ollama model found among installed models (authoritative
  // via /api/show capabilities, name-heuristic fallback). null = none found yet
  // or not probed. Used so a screenshot uses a vision model even when the
  // user's primary/auto-selected Ollama model is text-only.
  private ollamaVisionModel: string | null = null;
  // Cache: model id → vision support (avoids re-probing /api/show every request).
  private ollamaVisionCache: Map<string, boolean> = new Map();
  // Dedupe concurrent refreshOllamaVisionModel() calls (init + switch + lazy).
  private ollamaVisionRefreshInFlight: Promise<string | null> | null = null;
  // Until this time (ms epoch), the vision chain skips its bounded Ollama probe:
  // the last one found nothing vision-capable or ran out of budget. Without it a
  // user with Ollama selected and no vision model re-paid the probe per screenshot.
  private ollamaVisionNegativeUntil = 0;
  /** Test seam for VISION_INLINE_TEST_BUDGET_MS. */
  private visionInlineTestBudgetMs?: number;
  /** The screen-record request in flight, if any; an Ollama answer cancels it (see runVisionRequest('ollama')). */
  private ollamaRecordAbort?: AbortController | null;
  private ollamaStartedByApp: boolean = false;
  private geminiModel: string = GEMINI_FLASH_MODEL
  private customProvider: CustomProvider | null = null;

  // Fallback-eligible custom providers (e.g. OpenRouter configured via cURL) that
  // exist in the user's saved list but are NOT the currently-selected model.
  // Preserved across setModel() so the fallback chain can still reach them when
  // every cloud key is exhausted, even though `this.customProvider` was wiped to
  // null on selection of a different model (setModel line ~932). Without this,
  // the production scenario "OpenRouter configured but Gemini selected" loses
  // access to the user's paid OpenRouter key on every typed chat.
  private configuredCustomProviders: CustomProvider[] = [];
  private activeCurlProvider: CurlProvider | null = null;
  private groqFastTextMode: boolean = false;
  private codexCliConfig: CodexCliConfig = DEFAULT_CODEX_CLI_CONFIG;
  private knowledgeOrchestrator: any = null;
  private negotiationCoachingHandler: ((payload: unknown) => void) | null = null;
  private aiResponseLanguage: string = 'auto';
  private sttLanguage: string = 'english-us';
  private nativelyKey: string | null = null;
  // Last server-chosen model reported by the Natively API SSE stream (e.g.
  // 'gemini-3.1-flash-lite'). Diagnostics / E2E only — never affects routing.
  private lastProviderModel: string | null = null;

  // Rate limiters per provider to prevent 429 errors on free tiers
  private rateLimiters: ReturnType<typeof createProviderRateLimiters>;

  // Per-session breaker for DeepSeek permanent key/billing failures. Once a 402
  // Insufficient Balance or other isPermanentKeyError lands, we flip this true so
  // the fallback chain stops re-trying every rotation. Cleared on key reset
  // (set/clear via setDeepseekApiKey) or app restart. In-memory only — no IPC,
  // no DB write, so it costs nothing per request.
  private deepseekPermanentlyDead: boolean = false;

  /**
   * The user's own keys the provider refused for good on a judge rung or a
   * fast-model call (callFastModel), until when they are skipped
   * (JUDGE_DEAD_KEY_SKIP_MS). Cleared by that provider's key setter.
   * Lazily created: suites build this class without running field initialisers.
   */
  private judgeDeadKeys?: Map<JudgeKeyRung, number>;
  /** Own-key refusals so far (noteJudgeKeyRefused): the judge sees whether its fast pick was refused. */
  private ownKeyRefusals?: number;
  /** Refused own keys already reported (onOwnKeyRefused): once per key, again after its setter runs. */
  private ownKeyRefusalReported?: Set<JudgeKeyRung>;
  /**
   * Set by main: one of the user's own keys was refused for good. The overlay
   * says so (overlay/ownKeyRefusedCopy.mjs); before, the app skipped it in silence.
   */
  public onOwnKeyRefused: ((info: { provider: JudgeKeyRung; reason: 'no_credit' | 'invalid' }) => void) | null = null;

  // One-shot log flag — `DeepSeek permanently disabled…` only fires the first
  // time the chain skips after the breaker trips. Without this, every chat
  // for the rest of the session would emit the same warning line.
  private deepseekSkipWarned: boolean = false;

  // One-shot telemetry for the configured-custom last-resort rung. First fallback
  // to the saved-but-not-selected custom provider logs once per session.
  private configuredCustomSkipLogged: boolean = false;

  // Policy-aware provider router with circuit breaker
  private providerRouter: ProviderRouter;

  // Local-only mode: when enabled, cloud providers are blocked
  private isLocalOnlyMode: boolean = false;

  // Self-improving model version manager for vision analysis
  private modelVersionManager: ModelVersionManager;

  // ─── Streaming vision fallback: per-provider health + latency tracking ───
  // Powers the unified multimodal fallback chain (streamVisionWithFallback).
  // Circuit-breaker semantics (values sourced from LiteLLM/Opossum/OpenRouter
  // production defaults — see streamVisionWithFallback for citations):
  //   - transient failures (429/5xx/timeout/network): OPEN for VISION_TRANSIENT_COOLDOWN_MS
  //   - hard failures (401/403/quota/invalid key): OPEN for VISION_AUTH_COOLDOWN_MS
  //   - ttftEma: exponentially-weighted moving avg of time-to-first-token (alpha 0.2),
  //     used to reorder healthy providers fastest-first.
  private visionHealth: Map<string, VisionHealthEntry> = new Map();
  /** Which selection each leading screenshot rung last ran for (see buildVisionChain). */
  private visionLeadSelection?: Map<string, string>;

  // ─── Streaming TEXT fallback: per-provider health + TTFT tracking ────────
  // Twin of visionHealth for the text TTFT race (runStreamingTextFallback).
  // Kept separate so a provider being slow/down for text doesn't open its
  // vision breaker and vice-versa (different endpoints, different latencies).
  private textHealth: Map<string, VisionHealthEntry> = new Map();

  // ─── Observed first-token latency of the SELECTED answer provider ────────
  // Feeds the adaptive user-endpoint deadline (liveDeadlines.userEndpointBudgetMs).
  //
  // Deliberately NOT textHealth. That map is the emergency text RACE's breaker,
  // keyed by rung id ('custom', 'litellm'), and its ttftEma exists to reorder
  // rungs. Two different gateways both land on the id 'custom' there, which is
  // harmless for ordering and wrong for a deadline — one user's fast OpenRouter
  // would size the budget for their slow self-hosted proxy. This map is keyed by
  // the ENDPOINT (see answerLatencyKey), so editing a provider's base URL starts
  // a fresh measurement instead of inheriting a stale one, with no setter hook
  // to remember.
  //
  // maxMs is a DECAYING maximum, not a mean: a deadline sized off an average
  // lands near p50 and guillotines the tail, which is the exact geometry of the
  // vision-ceiling defect. The 0.9 decay lets one freak sample age out over
  // ~10 healthy turns instead of pinning the budget for the session.
  private answerLatency: Map<string, { maxMs: number; ewmaMs: number; count: number }> = new Map();

  /**
   * Stable identity for the endpoint that will answer the next text turn, or
   * null when that is not a user endpoint (nothing else adapts, so nothing else
   * is measured). With Fast Response Mode on a Background Model that is the
   * pick, not the Active Model: filing a Gemini pick's sub-second first tokens
   * under a selected LiteLLM proxy would narrow the proxy's budget until it
   * guillotined its own answers once fast mode was off.
   */
  private answerLatencyKey(): string | null {
    const pick = this.fastPickForTextTurn();
    if (pick) return FAST_PICK_USER_ENDPOINT_FAMILIES.has(pick.family) ? `model:${pick.modelId}` : null;
    return this.activeAnswerLatencyKey();
  }

  /** answerLatencyKey() for the Active Model — what its own rung measures against. */
  private activeAnswerLatencyKey(): string | null {
    if (this.customProvider) {
      const c: any = this.customProvider;
      return `custom:${c.id}:${c.baseUrl || c.model || ''}`;
    }
    if (this.activeCurlProvider) {
      const c: any = this.activeCurlProvider;
      return `curl:${c.id}:${c.curlCommand ? String(c.curlCommand).length : ''}`;
    }
    // Not behind an Ollama pick: currentModelId is then stale (custom / cURL returned above).
    if (!this.ownEndpointSelected() && (this.isLiteLLMModel(this.currentModelId) || this.isNvidiaNimModel(this.currentModelId) || this.isOpenRouterModel(this.currentModelId) || this.isFluxionModel(this.currentModelId) || this.isNinerouterModel(this.currentModelId) || this.isAgentRouterModel(this.currentModelId) || this.isOpencodeModel(this.currentModelId))) {
      return `model:${this.currentModelId}`;
    }
    return null;
  }

  /**
   * Record how long the selected provider took to produce its first token on a
   * turn that COMMITTED. Only committed turns are recorded: a turn aborted by
   * the deadline would otherwise teach the budget that this endpoint takes
   * exactly as long as the budget allows, which is a feedback loop that can only
   * ratchet upward.
   */
  public recordAnswerFirstToken(ms: number): void {
    if (!Number.isFinite(ms) || ms < 0) return;
    // A rescued answer's first token includes the failed pick's wait, so it
    // measures neither the pick nor the model that rescued it.
    if (this._fastTurn?.answered === 'rescued') return;
    const key = this.answerLatencyKey();
    if (!key) return;
    const prev = this.answerLatency.get(key);
    this.answerLatency.set(key, {
      // Rounded: this feeds a setTimeout and a log line, and a decaying float
      // accumulates a long fractional tail that makes both unreadable.
      maxMs: prev ? Math.round(Math.max(ms, prev.maxMs * 0.9)) : Math.round(ms),
      ewmaMs: prev ? Math.round(0.2 * ms + 0.8 * prev.ewmaMs) : Math.round(ms),
      count: (prev?.count ?? 0) + 1,
    });
  }

  // ─── A copy of the turn's ANSWER call, for its post-answer repairs ───────
  //
  // A repair used to be dispatched as `streamChat(repairPrompt, undefined,
  // undefined, undefined, true, true)`: no images, no transcript, no system
  // prompt, no scopes, no route. The answer had all of it. So the repair was
  // asked to improve an answer it could not see the evidence for — on a
  // screenshot turn it could not see the screenshot at all, and with
  // skipModeInjection still true it could not pull the reference files back
  // either. It was reasoning from the prior answer text alone.
  //
  // WhatToAnswerLLM already composes the answer as a single argument tuple with
  // ignoreKnowledgeMode/skipModeInjection BOTH true, which means the transcript,
  // the screenshot, the reference files, the realtime prompt and the mode prompt
  // are already baked into that tuple's message and system prompt rather than
  // injected downstream. So the tuple is self-contained and replaying it costs
  // no retrieval — the repair simply gets the turn the answer got.
  //
  // KEYED BY THE TURN'S ABORT SIGNAL, and a WeakMap so a finished turn's copy is
  // collectable. The key matters: replaying turn N-1's tuple on turn N would
  // hand the repair a stale transcript and a stale screenshot, which is strictly
  // worse than the `undefined` it passes today. A missing or mismatched key
  // returns null and the caller keeps its current arguments — and that is a live
  // branch, not an edge case: the ScopeFallback route and the Context-OS
  // refuse/clarify terminals never reach the compose step at all.
  private answerCallByTurn: WeakMap<object, Parameters<LLMHelper['streamChat']>> = new WeakMap();

  /** Longest prefix of the answer prompt a repair may inherit. */
  private static readonly REPLAYED_ANSWER_PROMPT_MAX_CHARS = 24000;

  /** Called by the ANSWER paths only. Repairs must never overwrite the copy. */
  public rememberAnswerCall(key: object | undefined | null, args: Parameters<LLMHelper['streamChat']>): void {
    if (!key || typeof key !== 'object') return;
    try { this.answerCallByTurn.set(key, args); } catch { /* never break the answer */ }
  }

  /**
   * The answer call's arguments, with the repair's own message and abort signal
   * substituted. Returns null when this turn has no remembered answer.
   *
   * The signal is REPLACED, never inherited. By the time a repair runs the
   * answer's controller may already be aborted — often that is why the repair is
   * running — and a replayed aborted signal yields zero tokens, trips no
   * "useful" threshold, and looks exactly like the old behaviour while being
   * silent about it.
   */
  public replayAnswerCall(
    key: object | undefined | null,
    repairMessage: string,
    signal?: AbortSignal,
    // A repair that has measured its need for more of the answer's prompt (the
    // claim pass: llm/claimVerifier.ts, CLAIM_VERIFIER_MATERIAL_MAX_CHARS) may
    // raise the cap for its own call. It can only raise it.
    opts?: { maxInheritedChars?: number },
  ): Parameters<LLMHelper['streamChat']> | null {
    if (!key || typeof key !== 'object') return null;
    const args = this.answerCallByTurn.get(key);
    if (!args) return null;
    // The answer prompt was already fitted to the model's context budget, so an
    // appended instruction pushes past what it was fitted to. Trim the INHERITED
    // half — never the repair instruction, which is the only part that says what
    // to do.
    const original = String(args[0] ?? '');
    const cap = Math.max(LLMHelper.REPLAYED_ANSWER_PROMPT_MAX_CHARS, Number(opts?.maxInheritedChars) || 0);
    // The design this turn is about sits at the END of the answer prompt, so a
    // plain head-cut dropped exactly the artifact the repair has to keep. It is
    // carried across the cut, whole (a block the cut would split is moved, not
    // left as half a block and a copy).
    let head = original.slice(0, cap);
    let keptDesign = '';
    if (original.length > cap) {
      const from = Math.max(0, cap - 16000);
      const block = /<active_design\b[\s\S]*?<\/active_design>/.exec(original.slice(from));
      if (block) {
        const startsAt = from + block.index;
        if (startsAt + block[0].length > cap) {
          if (startsAt < cap) head = original.slice(0, startsAt);
          keptDesign = `\n\n${block[0]}`;
        }
      }
    }
    const inherited = original.length > cap
      ? `${head}\n\n[...answer context truncated for the repair pass...]${keptDesign}`
      : original;
    const message = `${inherited}\n\n---\n${repairMessage}`;
    const replayed = [...args] as Parameters<LLMHelper['streamChat']>;
    replayed[0] = message;
    replayed[7] = signal;
    // The spread is SHALLOW, so the route object at [9] — and the
    // contextOsGeneration inside it — was the very same instance the answer
    // turn is still using. The govern branch sets
    // `governedEvidenceResolutionStarted = true` before it checks
    // `_cogEarly.evidencePack`, so any throw inside that try replaces the pack
    // with emptyEvidencePack({ answerPolicy: 'refuse_insufficient_evidence' }).
    // Reproduced: the repair's write turned the ANSWER's real pack into a
    // refuse-pack, which the post-stream validator and claim persistence then
    // read for an answer that had already been delivered. A repair must be able
    // to resolve its own evidence without editing the turn it is repairing.
    const route: any = replayed[9];
    if (route && typeof route === 'object') {
      const copy: any = { ...route };
      if (copy.contextOsGeneration && typeof copy.contextOsGeneration === 'object') {
        copy.contextOsGeneration = { ...copy.contextOsGeneration };
      }
      replayed[9] = copy;
    }
    return replayed;
  }

  /**
   * The turn's answer call, VERBATIM, for a regeneration after the first attempt
   * produced no answer in time.
   *
   * Distinct from replayAnswerCall, and the difference is the whole point. A
   * post-answer REPAIR has an answer to improve, so it appends an instruction
   * saying how. A REGENERATION has no answer at all — the request was correct
   * and simply did not come back — so the right second attempt is the same
   * request again: same prompt, same 180s transcript, same reference files,
   * same realtime prompt, same screenshot. Appending anything here would make
   * attempt 2 a different question from the one the user asked.
   *
   * Only the abort signal is swapped: the original was aborted by the deadline
   * driver's cleanup before this runs.
   */
  public retryAnswerCall(
    key: object | undefined | null,
    signal?: AbortSignal,
  ): Parameters<LLMHelper['streamChat']> | null {
    if (!key || typeof key !== 'object') return null;
    const args = this.answerCallByTurn.get(key);
    if (!args) return null;
    const retried = [...args] as Parameters<LLMHelper['streamChat']>;
    retried[7] = signal;
    // The regeneration is the same turn: it spends that turn's call budget (F-LAT-10).
    if (signal) this.callBudget().alias(signal, key);
    return retried;
  }

  /** Does this turn carry a screenshot? Repairs need it to size their deadline. */
  public replayedAnswerHasImages(key: object | undefined | null): boolean {
    if (!key || typeof key !== 'object') return false;
    const args = this.answerCallByTurn.get(key);
    return Array.isArray(args?.[1]) && (args![1] as string[]).length > 0;
  }

  /** What we have measured from the endpoint that will answer; null when unmeasured. */
  public observedAnswerLatency(): { maxMs: number; count: number } | null {
    return this.observedLatencyFor(this.answerLatencyKey());
  }

  private observedLatencyFor(key: string | null): { maxMs: number; count: number } | null {
    if (!key) return null;
    const e = this.answerLatency.get(key);
    return e ? { maxMs: e.maxMs, count: e.count } : null;
  }

  // Process-local cache of Gemini explicit context caches (caches.create).
  // Lifecycle and contract documented in GeminiPromptCache.ts.
  private geminiPromptCache: GeminiPromptCache = new GeminiPromptCache();

  // Prewarm dedupe — keys (provider|model|sha1(prompt)) already warmed this
  // session, so we don't re-fire warmup requests for the same static prefix.
  private _prewarmedKeys: Set<string> = new Set();

  // Cache-hit telemetry. Anthropic returns usage.cache_read_input_tokens on
  // every response; logging the first hit per session confirms the wiring works.
  // Without this, a silent threshold miss (prompt below the per-model minimum)
  // looks identical to a cache hit from outside — same response, same latency,
  // but 10× the cost.
  private _claudeCacheFirstHitLogged: boolean = false;

  // Read LIVE on every call — never memoised. esbuild inlines this module into
  // many entry bundles, so a cached policy would go stale in every bundle but
  // the one that wrote it. SettingsManager is anchored on globalThis, so the
  // read below is one truth across all of them.
  private getProviderScopePolicy(): ProviderDataScopePolicy | undefined {
    let stored: ProviderDataScopePolicy | undefined;
    try {
      const { SettingsManager } = require('./services/SettingsManager');
      stored = SettingsManager.getInstance().get('providerDataScopes');
    } catch {
      stored = undefined;
    }
    // Deny-only env override (NATIVELY_DENY_PROVIDER_SCOPES). It can add a
    // denial, never grant one, so it cannot be used to weaken the user's
    // choice — and it is what lets the enforcement path be exercised end to
    // end without a live settings store. Same helper the V3 layer uses, so the
    // two layers can never disagree about the effective policy.
    return applyEnvScopeDenials(stored, process.env[DENY_PROVIDER_SCOPES_ENV]);
  }

  private inferContextScopes(context?: string): ProviderDataScope[] {
    const scopes: ProviderDataScope[] = [];
    if (!context?.trim()) return scopes;
    if (/<reference_file|<active_mode_retrieved_context|mode_retrieval/i.test(context)) scopes.push('reference_files');
    if (/<meeting_history|USER-PROVIDED PERSONA CONTEXT|<user_context|<candidate_|<active_mode_custom_instructions/i.test(context)) scopes.push('profile_history');
    if (/<post_call_summary|meeting summary|silent meeting summarizer|silent meeting note-taker/i.test(context)) scopes.push('post_call_summary');
    if (PREMIUM_PROFILE_BLOCK_RE.test(context)) scopes.push('profile_history');
    // Context Intelligence V3 evidence markup. The patterns above are the
    // LEGACY tag vocabulary; V3 has been the default answer path since
    // 2026-07-30 and packs every source as `<evidence source_type="…">`, which
    // matched none of them — so a V3-composed payload was inferred to carry no
    // scope at all and no toggle was enforced on the shipped default path.
    scopes.push(...dataScopesForEvidenceMarkup(context));
    return [...new Set(scopes)];
  }

  private inferEmbeddedMessageScopes(message?: string): ProviderDataScope[] {
    const scopes: ProviderDataScope[] = [];
    if (!message?.trim()) return scopes;
    if (/<reference_file|<active_mode_retrieved_context|mode_retrieval/i.test(message)) scopes.push('reference_files');
    if (/<meeting_history|USER-PROVIDED PERSONA CONTEXT|<user_context|<candidate_|<active_mode_custom_instructions/i.test(message)) scopes.push('profile_history');
    if (/<post_call_summary/i.test(message)) scopes.push('post_call_summary');
    if (PREMIUM_PROFILE_BLOCK_RE.test(message)) scopes.push('profile_history');
    // V3 evidence markup — see inferContextScopes. A V3 prompt carries its
    // evidence in the MESSAGE (context is undefined), so this is the branch
    // that actually fires on the default path.
    scopes.push(...dataScopesForEvidenceMarkup(message));
    // V3 renders prior-turn continuity as a labelled prose section rather than
    // as evidence; it is CONVERSATION_STATE data, i.e. transcript scope.
    if (/^# Conversation so far$/m.test(message)) scopes.push('transcript');
    // The system design on the table is prior assistant output about the
    // conversation — the same CONVERSATION_STATE class (diagramPromptSignals.ts).
    if (/<active_design\b/.test(message)) scopes.push('transcript');
    // What was said in the meeting, handed to a drawing of the conversation
    // (withMeetingSpeechForDiagramTurn): the transcript itself.
    if (/<conversation_so_far>/.test(message)) scopes.push('transcript');
    return [...new Set(scopes)];
  }

  private stripDeniedScopedBlocksFromMessage(message: string, deniedScopes: ProviderDataScope[]): string {
    let scrubbed = message;
    if (deniedScopes.includes('reference_files')) {
      scrubbed = scrubbed
        .replace(/<active_mode_retrieved_context[\s\S]*?<\/active_mode_retrieved_context>\s*/gi, '')
        .replace(/<reference_file\b[\s\S]*?<\/reference_file>\s*/gi, '')
        .replace(/<document_identity\b[\s\S]*?<\/document_identity>\s*/gi, '')
        // Strip both old and new guard tag names so existing log/scrub
        // behaviour is preserved across the 2026-06-27 rename.
        .replace(/<reference_grounding_guard>[\s\S]*?<\/reference_grounding_guard>\s*/gi, '')
        .replace(/<evidence_use_rule>[\s\S]*?<\/evidence_use_rule>\s*/gi, '');
    }
    if (deniedScopes.includes('profile_history')) {
      scrubbed = scrubbed
        .replace(/USER-PROVIDED PERSONA CONTEXT:[\s\S]*?(?=\n\n(?:<|USER QUESTION:)|$)/gi, '')
        .replace(/<user_context\b[\s\S]*?<\/user_context>\s*/gi, '')
        .replace(/<active_mode_custom_instructions\b[\s\S]*?<\/active_mode_custom_instructions>\s*/gi, '')
        .replace(/<candidate_[a-z0-9_:-]+\b[\s\S]*?<\/candidate_[a-z0-9_:-]+>\s*/gi, '')
        .replace(/<meeting_history\b[\s\S]*?<\/meeting_history>\s*/gi, '')
        .replace(PREMIUM_PROFILE_BLOCK_STRIP_RE, '');
    }
    if (deniedScopes.includes('post_call_summary')) {
      scrubbed = scrubbed.replace(/<post_call_summary\b[\s\S]*?<\/post_call_summary>\s*/gi, '');
    }
    // TRANSCRIPT had NO branch at all. Enforcement for it was `context =
    // undefined` and nothing else, so a payload carrying the transcript inside
    // the MESSAGE (every V3 turn, and the legacy assemblers below) shipped
    // byte-identical while `logScopeFallback(scope, 'omitting')` printed a line
    // claiming it had been removed.
    if (deniedScopes.includes('transcript')) {
      scrubbed = scrubbed
        .replace(/<transcript\b[\s\S]*?<\/transcript>\s*/gi, '')
        .replace(/<recent_transcript\b[\s\S]*?<\/recent_transcript>\s*/gi, '')
        // Defence in depth: the resolver already withholds the design when the
        // transcript scope is denied; a block that reached here anyway goes too.
        .replace(/<active_design\b[\s\S]*?<\/active_design>\s*/gi, '')
        // The same for what was said in the meeting. It is built only where
        // the transcript may go (activeDesignShareable), which includes "the
        // model is on this device" — and a local model that turns out to be
        // unreachable hands the turn to a provider with the block still in it.
        .replace(/<conversation_so_far>[\s\S]*?<\/conversation_so_far>\s*/gi, '')
        // V3's prior-turn continuity section (CONVERSATION_STATE data). Runs to
        // the next top-level section or tag, both of which the composer emits
        // after a blank line.
        //
        // Start anchor is `(?:^|\n)`, NOT `(?:^|\n\n)`. Detection above is
        // `/^# Conversation so far$/m`, whose `^` matches after ANY newline, so
        // a heading preceded by a single `\n` was classified as transcript and
        // then not stripped at all. `(?:^|\n)` is that same "start of line"
        // condition written without the `/m` flag — which the flag must stay
        // off for, because with `/m` the `$` in the lookahead below would match
        // every line end and the lazy body would stop after the section's FIRST
        // line: a strictly worse leak than the one being fixed.
        //
        // KNOWN REMAINING GAP, not an oversight: a conversation summary whose
        // own text contains a blank line followed by `#` or `<` ends the match
        // early and the remainder survives. The obvious fix — an alternation on
        // the composer's known following-section literals — was rejected: those
        // literals are not stable, and any miss silently swallows the whole
        // `# Evidence` block on a turn where only `transcript` was denied,
        // turning a privacy strip into a retrieval outage. This regex is a
        // BACKSTOP; primary enforcement is engine-bridge.ts:190, which nulls
        // convoSummary before composing, so nothing reaches here on the live
        // path.
        .replace(/(?:^|\n)# Conversation so far(?:\n[\s\S]*?)?(?=\n\n[#<]|$)/g, '');
    }

    // ── Context Intelligence V3 evidence blocks ─────────────────────────────
    // The transport-layer BACKSTOP. The primary enforcement is the filter in
    // engine-bridge, which runs before packing so the composed instructions
    // agree with the evidence that survived. This exists for prompts that reach
    // a transport without having been through that filter.
    //
    // Safe to match with a regex: context-packer's esc() XML-escapes every
    // attribute value and all content, so no `<`/`>` from a document can forge
    // or prematurely close an <evidence> tag.
    const deniedSourceTypes = sourceTypesForScopes(deniedScopes);
    if (deniedSourceTypes.size > 0 && /<evidence\b/i.test(scrubbed)) {
      let removed = 0;
      // The scopes that ACTUALLY removed something — not every denied scope.
      // The notice is read by the model and quoted to the user, so naming a
      // scope that withheld nothing would be its own small lie.
      const removedScopes = new Set<ProviderDataScope>();
      scrubbed = scrubbed.replace(/<evidence\b[^>]*>[\s\S]*?<\/evidence>\s*/gi, (block) => {
        const match = /\bsource_type="([A-Za-z_]+)"/.exec(block);
        if (match && deniedSourceTypes.has(match[1])) {
          removed += 1;
          const scope = dataScopeForSourceType(match[1]);
          if (scope) removedScopes.add(scope);
          return '';
        }
        return block;
      });
      if (removed > 0) {
        // Never leave a prompt whose instructions describe evidence that is no
        // longer there: an "# Evidence" heading over nothing, with a
        // checked-absence contract still in the system prompt, is a fabrication
        // engine. Say what happened, in the prompt, where the model can act on
        // it.
        const named = [...removedScopes];
        scrubbed += `\n\n<evidence_withheld scopes="${named.join(',')}">`
          + `${removed} piece(s) of evidence were removed from this prompt by a privacy setting in this app `
          + `(Settings > AI Providers > Privacy — cloud data scopes: ${scopeLabels(named)}). `
          + 'Treat NO evidence here as a complete record, never state that something is absent from a source, '
          + 'and do not answer from general knowledge in place of the withheld material. If the question cannot '
          + 'be answered from what remains, say plainly that a privacy setting is withholding it.'
          + '</evidence_withheld>';
      }
    }
    return scrubbed.replace(/\n{3,}/g, '\n\n').trim();
  }

  /**
   * The data scopes a payload carries.
   *
   * `extraScopes` is what the CALLER declares — always prefer it. The
   * transcript rule below is the LAST-BOUNDARY backstop: the ~20
   * assertOutboundScopes() sites sit inside the individual provider methods
   * (generateWithGroq, callNatively, …), which are reached from dozens of call
   * paths and know nothing about the payload's provenance. Treating any
   * non-empty payload there as transcript-bearing is deliberately conservative:
   * it is the only thing standing between those sites and an unclassified send.
   *
   * The removed `&& extraScopes.length === 0` guard was NOT that conservatism —
   * it was a hole in it. It made any OTHER detected scope suppress transcript
   * detection entirely, so a payload with a reference-file block was checked for
   * reference_files and silently exempted from the transcript check, while the
   * very same payload with no detected scope WAS checked. It also desynchronised
   * the two layers: the gate in _streamChatInner (which does have extraScopes)
   * would clear a payload the provider-level assert then rejected, turning a
   * "route this to Ollama" outcome into "all providers failed".
   */
  private scopesForPayload(text: string, imagePaths?: string[], extraScopes: ProviderDataScope[] = []): ProviderDataScope[] {
    const scopes = new Set<ProviderDataScope>(extraScopes);
    if (text.trim().length > 0) scopes.add('transcript');
    if (imagePaths?.length) scopes.add('screenshots');
    return [...scopes];
  }

  /**
   * Provider-label → disabled-provider family.
   *
   * `custom_curl`/`custom_provider` map to the literal family id `'custom'`,
   * which is what the Providers panel's "Disable custom providers (keeps them
   * saved)" toggle writes. They were previously omitted on the rationale that
   * "a custom provider's family id is its own opaque id, not recoverable from
   * this label" — true of a PER-PROVIDER disable, but the toggle the UI
   * actually ships is the family one, so the omission left the only case the
   * user can reach uncovered. A rate-limited primary then cascaded onto
   * `if (this.customProvider)` and sent transcript / reference-file /
   * screenshot data to the user's own endpoint after they had switched custom
   * providers off.
   *
   * STILL NOT COVERED, deliberately and unavoidably: disabling ONE individual
   * custom provider by its opaque id. Both labels below are shared by every
   * custom provider, so the id of the specific one being called is genuinely
   * not recoverable at this boundary. That case is enforced upstream, where
   * the provider object is in hand — not here.
   */
  private static readonly PROVIDER_LABEL_FAMILY: Readonly<Record<string, string>> = {
    gemini: 'gemini', groq: 'groq', natively: 'natively', openai: 'openai',
    claude: 'claude', deepseek: 'deepseek', litellm: 'litellm', codex: 'codex-cli',
    // Present so the last-boundary disabled check actually runs: the lookup is
    // `if (family && ...)`, so an absent entry removes the guard silently
    // rather than failing. The client getter is the primary guard; this is the
    // backstop for any path that reaches the provider without passing it.
    ninerouter: 'ninerouter',
    agentrouter: 'agentrouter',
    opencode: 'opencode',
    antigravity: 'antigravity', custom_curl: 'custom', custom_provider: 'custom',
  };

  /**
   * True when a Gemini `contents` array carries an image part.
   *
   * DERIVED, never passed in. `generateContent` takes no `imagePaths` — the
   * image rides inside `contents` as an `inlineData`/`fileData` part — so an
   * opt-in "hasImages" argument would re-open this hole the moment a future
   * caller forgot it, which is exactly how the boundary was bypassed the first
   * time.
   *
   * Handles BOTH shapes the Gemini SDK accepts. Bare parts
   * (`[{ text }, { inlineData }]`) is what every current caller of
   * generateContent builds — generateWithVisionFallback's two Gemini branches
   * and runVisionRequest. Role-shaped turns
   * (`[{ role, parts: [{ inlineData }] }]`) reach the SDK today only from
   * generateContentStructured, which calls `client.models.generateContent`
   * DIRECTLY and so never passes through here; that branch is therefore
   * defensive, and deliberately so — the whole defect being fixed is a check
   * that covered the shapes in front of it and not the shape someone added
   * next.
   */
  private static geminiContentsCarryImages(contents: unknown): boolean {
    const isImagePart = (part: any): boolean =>
      Boolean(part) && typeof part === 'object' && (Boolean(part.inlineData) || Boolean(part.fileData));
    for (const entry of Array.isArray(contents) ? contents : [contents]) {
      if (!entry || typeof entry !== 'object') continue;
      if (isImagePart(entry)) return true;
      const parts = (entry as any).parts;
      if (Array.isArray(parts) ? parts.some(isImagePart) : isImagePart(parts)) return true;
    }
    return false;
  }

  /**
   * The screen-understanding decision for this turn, resolved LIVE.
   *
   * `localVisionAvailable` is probed only when the decision could depend on it,
   * because the probe is a round trip to the local runtime.
   */
  private async resolveOutboundVisionDecision(
    imagePaths: string[] | undefined,
    screenshotsScopeAllowed: boolean,
  ): Promise<{ decision: import('./llm/visionPolicy').VisionDecision; localAvailable: boolean; localTarget: 'ollama' | 'custom' | null }> {
    const decision = resolveVisionPolicy({
      hasImages: Boolean(imagePaths?.length),
      mode: readScreenUnderstandingMode(),
      screenshotsScopeAllowed,
      visionProviderAvailable: this.anyVisionProviderAvailable(),
    });
    if (decision.action !== 'local_only') return { decision, localAvailable: false, localTarget: null };
    // The SELECTED custom endpoint, when it is on this machine or the local
    // network and reads images (2026-10-01). Only Ollama counted here, so an
    // LM Studio or llama.cpp user in "Keep screenshots on this device" mode was
    // told no local vision model exists and pointed at Ollama — while the
    // screen pre-pass (VisionProviderRegistry) already used that same endpoint
    // as a local one. A custom selection and Ollama are mutually exclusive.
    //
    // `localAvailable` keeps meaning "Ollama can take it": the three
    // non-streaming callers dispatch to callOllama on it and know nothing of a
    // custom endpoint. Only the live streaming site reads `localTarget`.
    if (this.localCustomVisionProvider()) return { decision, localAvailable: false, localTarget: 'custom' };
    const ollama = this.useOllama && await this.ensureOllamaModelSelected(true);
    return { decision, localAvailable: ollama, localTarget: ollama ? 'ollama' : null };
  }

  /**
   * The selected custom provider, when a screenshot that must stay on this
   * device may go to it: its host is loopback or private (never assumed), its
   * template can carry an image, and it is not switched off.
   */
  private localCustomVisionProvider(): CustomProvider | null {
    const provider = this.customProvider;
    if (!provider) return null;
    if (!customProviderIsLocal(provider) || !customProviderSupportsVision(provider)) return null;
    if (this.isProviderDisabled('custom') || this.isProviderDisabled(provider.id)) return null;
    return provider;
  }

  /** Live, fail-OPEN: a credential-store failure must not start refusing turns
   *  that would otherwise have been answered. */
  private anyVisionProviderAvailable(): boolean {
    if (!this.isProviderDisabled('antigravity') && this.antigravitySignedIn()) return true;
    try {
      const { CredentialsManager } = require('./services/CredentialsManager');
      const cm = CredentialsManager.getInstance();
      return cm.anyVisionProviderConfigured?.() ?? true;
    } catch {
      return true;
    }
  }

  /** Antigravity's status reads its tokens from the credential store. If that
   *  throws, Antigravity is unusable, which says nothing about the other
   *  providers: answer false and let anyVisionProviderAvailable's own
   *  credential check (fail-open by itself) decide. Throwing skipped that check
   *  and failed the whole turn; returning true would skip it too. */
  private antigravitySignedIn(): boolean {
    try {
      return AntigravityService.getInstance().getStatus().signedIn;
    } catch {
      return false;
    }
  }

  /**
   * The private_vision half of the outbound boundary, split out so a call site
   * that HAS images but no image PATHS can still enforce it — `generateContent`
   * carries its image inside the Gemini `contents` array, so it has no
   * `imagePaths` to hand to `assertOutboundScopes`.
   *
   * Every caller is a CLOUD provider (the local runtime is reached through
   * callOllama/streamWithOllama, which do not pass through here), so under
   * private_vision an image arriving here is exactly the send the setting
   * promises never happens.
   */
  private assertOutboundImagesAllowed(provider: string, hasImages: boolean): void {
    // The custom label alone cannot say whether the pixels stay on the machine —
    // the same label covers a loopback Ollama gateway and a public OpenRouter
    // endpoint — so the active provider's own host classification is supplied.
    // Without it, widening anyLocalVisionProviderConfigured() to count local
    // custom providers produced the worst of both: the gate promised local
    // vision, and then THIS boundary threw VisionPolicyError at dispatch.
    if (hasImages && !isLocalVisionProvider(provider, { customProviderIsLocal: customProviderIsLocal(this.customProvider) })
      && readScreenUnderstandingMode() === 'private_vision') {
      throw new VisionPolicyError(provider, PRIVATE_VISION_NO_LOCAL_MESSAGE);
    }
  }

  /**
   * The last boundary before a payload leaves for a named provider.
   *
   * WHAT THIS IS NOT (corrected 2026-08-01): this was previously commented as
   * holding "by construction … for any path that reaches a provider call
   * another way", on the claim that these call sites "are already the one place
   * every provider request passes through". That was FALSE, and an adversarial
   * review drove a screenshot to Gemini, Groq and Claude through the gap:
   *   • generateContent passed no imagePaths (the image is inside `contents`),
   *     so neither the private_vision check nor the `screenshots` scope could
   *     see it;
   *   • generateWithClaude and generateWithGroqMultimodal did not call this at
   *     all, despite both accepting imagePaths and building image blocks;
   *   • generateWithCodexCli / streamWithCodexCli never reached it either —
   *     the sharpest case, since visionPolicy.ts singles Codex out as the
   *     provider that LOOKS local and is not.
   * All five now call in (generateContent via assertOutboundImagesAllowed plus
   * an explicit `screenshots` extraScope, since it has no paths to classify).
   *
   * The honest invariant is therefore NOT "by construction" but: this is a
   * BACKSTOP that holds for every send path wired into it, and the wiring is
   * checked by ProviderDataScopeOutbound / ScreenUnderstandingModeEnforcement,
   * which enumerate the image-bearing provider methods and assert each one
   * refuses. A NEW provider method is covered only when it is added here and to
   * that enumeration — nothing about the shape of the code makes it automatic.
   */
  private assertOutboundScopes(provider: string, text: string, imagePaths?: string[], extraScopes: ProviderDataScope[] = []): void {
    this.assertOutboundImagesAllowed(provider, Boolean(imagePaths?.length) || extraScopes.includes('screenshots'));
    // LAST-BOUNDARY disabled-provider check. The client getters stop every
    // cascade branch from selecting a switched-off provider; this is the
    // backstop for a path that reaches a provider call another way (the custom
    // and Codex families have no client getter at all, so for them it is the
    // only structural check).
    const family = LLMHelper.PROVIDER_LABEL_FAMILY[provider];
    if (family && this.isProviderDisabled(family)) {
      throw new ProviderDisabledError(provider);
    }
    // Text read off a screenshot that was KEPT ON THIS DEVICE (2026-10-01).
    // The prompt builders already leave it out unless the selected provider
    // is local; this is the backstop for every way a payload can still reach
    // a cloud provider after that — a cloud spare behind a local endpoint, a
    // Background Model pick, a selection changed mid-turn. Fails closed.
    if (hasOnDeviceScreenText(text) && !this.outboundLabelIsOnDevice(provider)) {
      throw new VisionPolicyError(provider, ON_DEVICE_SCREEN_REFUSED_MESSAGE);
    }
    assertProviderDataScopes(provider, this.scopesForPayload(text, imagePaths, extraScopes), this.getProviderScopePolicy());
  }

  /** Is this outbound label a provider on this device? Only a custom or cURL endpoint can be; every named provider is hosted. */
  private outboundLabelIsOnDevice(provider: string): boolean {
    if (provider === 'custom_provider') return customProviderIsLocal(this.customProvider);
    if (provider === 'custom_curl') return customProviderIsLocal(this.activeCurlProvider);
    return false;
  }

  /**
   * Does a turn answered by the SELECTED provider stay on this device? Ollama
   * on this machine or network, or a custom / cURL endpoint whose request goes
   * to a private host. Same precedence as getDirectAssistSelection: a custom
   * provider IS the selection even when the Ollama flag is still set.
   */
  public selectionStaysOnDevice(): boolean {
    if (this.customProvider) return customProviderIsLocal(this.customProvider);
    if (this.activeCurlProvider) return customProviderIsLocal(this.activeCurlProvider);
    if (this.useOllama) return customProviderIsLocal({ curlCommand: this.ollamaUrl });
    return false;
  }

  private getDeniedOutboundScopes(text: string, imagePaths?: string[], extraScopes: ProviderDataScope[] = []): ProviderDataScope[] {
    return getDeniedDataScopes(this.scopesForPayload(text, imagePaths, extraScopes), this.getProviderScopePolicy());
  }

  /**
   * Turn a privacy refusal into text that names the switch responsible and the
   * action that would actually change the outcome. Returns null for anything
   * else, so the caller falls through to its normal error handling.
   *
   * These refusals are DELIBERATE outcomes of a user setting, so they must not
   * be reported like transient provider failures — "please try again" is wrong
   * advice for a state that only Settings can change. This is also the only
   * consumer of VisionPolicyError.userMessage, which was otherwise dead text.
   *
   * Name-matched on purpose: main-process modules are inlined per esbuild entry
   * bundle, so `instanceof` fails whenever thrower and catcher are in different
   * bundles.
   */
  private describePrivacyRefusal(error: any): string | null {
    const name = error?.name;
    if (name === 'VisionPolicyError') {
      return error.userMessage || error.message || null;
    }
    if (name === 'ProviderScopeError') {
      const denied = Array.isArray(error.deniedScopes) ? error.deniedScopes : [];
      const labels = denied.length ? scopeLabels(denied) : 'Some data';
      return `${labels} ${denied.length === 1 ? 'is' : 'are'} switched off for cloud providers in `
        + `Settings > AI Providers > Privacy, and no local model is available to handle `
        + `${denied.length === 1 ? 'it' : 'them'}. Nothing was sent. Re-enable `
        + `${denied.length === 1 ? 'that data type' : 'those data types'}, or select a local `
        + `model under Local & Gateways, then ask again.`;
    }
    if (name === 'ProviderDisabledError') {
      return `${error.provider || 'That provider'} is switched off in Settings > AI Providers, `
        + `and no other provider was available for this request. Switch it back on, or enable `
        + `another provider, then ask again.`;
    }
    return null;
  }

  private logScopeFallback(scope: ProviderDataScope, action: 'routing' | 'omitting'): void {
    if (action === 'routing') {
      console.warn(`[ScopeFallback] ${scope} denied for cloud; routing to Ollama`);
      return;
    }
    console.warn(`[ScopeFallback] ${scope} denied; Ollama unavailable, omitting from context`);
  }

  constructor(apiKey?: string, useOllama: boolean = false, ollamaModel?: string, ollamaUrl?: string, groqApiKey?: string, openaiApiKey?: string, claudeApiKey?: string, deepseekApiKey?: string, nvidiaNimApiKey?: string) {
    this.useOllama = useOllama

    // Initialize rate limiters
    this.rateLimiters = createProviderRateLimiters();

    // Initialize policy-aware provider router
    this.providerRouter = new ProviderRouter();

    // Initialize model version manager
    this.modelVersionManager = new ModelVersionManager();

    // Initialize Groq client if API key provided
    if (groqApiKey) {
      this.groqApiKey = groqApiKey
      this.groqClient = new Groq({ apiKey: groqApiKey })
      console.log(`[LLMHelper] Groq client initialized with model: ${GROQ_MODEL}`)
    }

    // Initialize OpenAI client if API key provided
    if (openaiApiKey) {
      this.openaiApiKey = openaiApiKey
      this.openaiClient = new OpenAI({ apiKey: openaiApiKey })
      console.log(`[LLMHelper] OpenAI client initialized with model: ${OPENAI_MODEL}`)
    }

    // Initialize Claude client if API key provided
    if (claudeApiKey) {
      this.claudeApiKey = claudeApiKey
      this.claudeClient = new Anthropic({ apiKey: claudeApiKey })
      console.log(`[LLMHelper] Claude client initialized with model: ${CLAUDE_MODEL}`)
    }

    // Initialize DeepSeek client if API key provided (OpenAI-compatible)
    if (deepseekApiKey) {
      this.deepseekApiKey = deepseekApiKey
      this.deepseekClient = new OpenAI({ apiKey: deepseekApiKey, baseURL: DEEPSEEK_BASE_URL })
      console.log(`[LLMHelper] DeepSeek client initialized with model: ${DEEPSEEK_MODEL}`)
    }
    if (nvidiaNimApiKey) this.setNvidiaNimApiKey(nvidiaNimApiKey)

    if (useOllama) {
      this.ollamaUrl = ollamaUrl || "http://127.0.0.1:11434"
      this.ollamaModel = ollamaModel || ""
      console.log(`[LLMHelper] Using Ollama with model: ${this.ollamaModel || '(auto-detect)'}`)

      // Auto-detect first installed model when none specified.
      this.initializeOllamaModel()
    } else if (apiKey) {
      this.apiKey = apiKey
      // Initialize with v1alpha API version for Gemini 3 support
      this.client = new GoogleGenAI({
        apiKey: apiKey,
        httpOptions: { apiVersion: "v1alpha" }
      })
      // console.log(`[LLMHelper] Using Google Gemini 3 with model: ${this.geminiModel} (v1alpha API)`)
    } else {
      console.warn("[LLMHelper] No API key provided. Client will be uninitialized until key is set.")
    }
  }

  public setApiKey(apiKey: string) {
    const trimmed = (apiKey || '').trim();
    // Cache resource names are scoped to the old key's project — drop them so
    // we don't reuse a stale/expired-key cache (the root cause behind the
    // "API key expired" cache.create failures). Also clear the vision circuit
    // breaker for Gemini so a freshly-entered key is retried immediately.
    this.geminiPromptCache.clear();
    // Every Gemini rung, the selected-model one included: since 2026-10-01 a
    // selection whose breaker is open does not lead, so a rung left out here
    // would keep a fresh key's selection off the front for the cooldown.
    for (const id of ['gemini_flash_lite', 'gemini_flash', 'gemini_pro', 'gemini_selected']) this.visionHealth.delete(id);
    this.textHealth.delete('gemini_flash'); // text race uses gemini_flash — retry fresh key immediately
    this.judgeDeadKeys?.delete('gemini'); this.ownKeyRefusalReported?.delete('gemini');
    if (!trimmed) {
      this.apiKey = null;
      this.client = null;
      console.log("[LLMHelper] Gemini API Key cleared.");
      return;
    }
    this.apiKey = trimmed;
    this.client = new GoogleGenAI({
      apiKey: trimmed,
      httpOptions: { apiVersion: "v1alpha" }
    })
    console.log("[LLMHelper] Gemini API Key updated.");
  }

  // Thinking-mode models burn num_predict in <think> blocks unless `think:false` is sent.
  private isThinkingModel(modelId: string): boolean {
    if (!modelId) return false;
    return /^qwen3/i.test(modelId)
      || /qwq/i.test(modelId)
      || /deepseek-r1/i.test(modelId)
      || /(^|[^a-z])o1([^a-z]|$)/i.test(modelId);
  }

  public setGroqApiKey(apiKey: string) {
    const trimmed = (apiKey || '').trim();
    this._groqLocalDisabled = false;
    this.visionHealth.delete('groq'); // fresh key → retry immediately, skip auth cooldown
    this.textHealth.delete('groq');
    this.judgeDeadKeys?.delete('groq'); this.ownKeyRefusalReported?.delete('groq');
    if (!trimmed) {
      this.groqApiKey = null;
      this.groqClient = null;
      console.log("[LLMHelper] Groq API Key cleared.");
      return;
    }
    this.groqApiKey = trimmed;
    this.groqClient = new Groq({ apiKey: trimmed });
    console.log("[LLMHelper] Groq API Key updated.");
  }

  public setOpenaiApiKey(apiKey: string) {
    const trimmed = (apiKey || '').trim();
    this.visionHealth.delete('openai'); // fresh key → retry immediately, skip auth cooldown
    this.visionHealth.delete('openai_selected');
    this.textHealth.delete('openai');
    this.judgeDeadKeys?.delete('openai'); this.ownKeyRefusalReported?.delete('openai');
    if (!trimmed) {
      this.openaiApiKey = null;
      this.openaiClient = null;
      console.log("[LLMHelper] OpenAI API Key cleared.");
      return;
    }
    this.openaiApiKey = trimmed;
    this.openaiClient = new OpenAI({ apiKey: trimmed });
    console.log("[LLMHelper] OpenAI API Key updated.");
  }

  public setClaudeApiKey(apiKey: string) {
    const trimmed = (apiKey || '').trim();
    this.visionHealth.delete('claude'); // fresh key → retry immediately, skip auth cooldown
    this.visionHealth.delete('claude_selected');
    this.textHealth.delete('claude');
    this.judgeDeadKeys?.delete('claude'); this.ownKeyRefusalReported?.delete('claude');
    if (!trimmed) {
      this.claudeApiKey = null;
      this.claudeClient = null;
      console.log("[LLMHelper] Claude API Key cleared.");
      return;
    }
    this.claudeApiKey = trimmed;
    this.claudeClient = new Anthropic({ apiKey: trimmed });
    console.log("[LLMHelper] Claude API Key updated.");
  }

  public setDeepseekApiKey(apiKey: string) {
    const trimmed = (apiKey || '').trim();
    this.visionHealth.delete('deepseek'); // fresh key → its selection leads again at once
    this.judgeDeadKeys?.delete('deepseek'); this.ownKeyRefusalReported?.delete('deepseek');
    if (!trimmed) {
      this.deepseekApiKey = null;
      this.deepseekClient = null;
      // User cleared the key — also drop the breaker so the next time they add a
      // key (even the same one) the chain can retry. Pair with the new-key branch
      // below so any state change resets both flags.
      this.deepseekPermanentlyDead = false;
      this.deepseekSkipWarned = false;
      console.log("[LLMHelper] DeepSeek API Key cleared.");
      return;
    }
    this.deepseekApiKey = trimmed;
    this.deepseekClient = new OpenAI({ apiKey: trimmed, baseURL: DEEPSEEK_BASE_URL });
    // New key — clear any prior session-level permanent cooldown (402 trip) so
    // the breaker gives the new key a chance (a re-saved same-dead key will trip
    // again on the first request, correctly).
    this.deepseekPermanentlyDead = false;
    this.deepseekSkipWarned = false;
    console.log("[LLMHelper] DeepSeek API Key updated.");
  }

  public setNvidiaNimApiKey(apiKey: string) {
    const trimmed = (apiKey || '').trim();
    this.nvidiaNimApiKey = trimmed || null;
    this.nvidiaNimClient = trimmed ? new OpenAI({ apiKey: trimmed, baseURL: NVIDIA_NIM_BASE_URL }) : null;
    this.textHealth.delete('nvidia_nim');
    this.visionHealth.delete('nvidia_nim');
    console.log(`[LLMHelper] NVIDIA NIM API Key ${trimmed ? 'updated' : 'cleared'}.`);
  }

  /**
   * The SAME key CredentialsManager hands the embedding and rerank providers —
   * one OpenRouter credential, three consumers. Setting it here only builds the
   * chat client; the retrieval side is activated by CredentialsManager itself.
   */
  public setOpenrouterApiKey(apiKey: string) {
    const trimmed = (apiKey || '').trim();
    this.openrouterApiKey = trimmed || null;
    this.openrouterClient = trimmed
      ? new OpenAI({ apiKey: trimmed, baseURL: OPENROUTER_BASE_URL, defaultHeaders: OPENROUTER_ATTRIBUTION_HEADERS })
      : null;
    this.textHealth.delete('openrouter');
    this.visionHealth.delete('openrouter');
    console.log(`[LLMHelper] OpenRouter API Key ${trimmed ? 'updated' : 'cleared'}.`);
  }

  /**
   * Configure Fluxion AI.
   *
   * MEASURED on two real keys, and the truth is asymmetric — neither the docs'
   * version nor the simpler story an earlier revision of this comment told:
   *
   *   Claude group (2026-09-18): 200 on BOTH /v1/chat/completions AND
   *     /v1/messages for the same model. The gateway transcodes; the OpenAI
   *     chunks it streams back still carry Anthropic `msg_…` ids. The docs claim
   *     Claude groups answer on /v1/messages only — that is wrong.
   *   GLM group (2026-09-19): /v1/chat/completions 200, but /v1/messages is a
   *     hard **403 `{"message":"This group does not allow /v1/messages
   *     dispatch","type":"permission_error"}`**.
   *
   * So the group DOES gate the protocol, just not the way the docs describe:
   * the Anthropic endpoint is the RESTRICTED one, and /v1/chat/completions is
   * the universal one. That makes 'openai' the correct default for every group
   * — it is the only protocol observed to work on all of them — and makes the
   * 'anthropic' option a narrow escape hatch, not a per-group requirement.
   * Exactly one client is built, so a request can never go out on the protocol
   * the user did not choose.
   *
   * Test Connection and the catalogue fetch do NOT use either client — they are
   * raw axios calls against GET /v1/models with a Bearer header, which the
   * gateway accepts regardless of group (it takes Authorization, x-api-key and
   * x-goog-api-key on every route). So neither breaks when protocol is
   * 'anthropic'.
   */
  public setFluxionConfig(apiKey: string, protocol: 'openai' | 'anthropic' = 'openai') {
    const trimmed = (apiKey || '').trim();
    this.fluxionApiKey = trimmed || null;
    this.fluxionProtocol = protocol === 'anthropic' ? 'anthropic' : 'openai';
    this.fluxionOpenAIClient = trimmed && this.fluxionProtocol === 'openai'
      ? new OpenAI({ apiKey: trimmed, baseURL: FLUXION_OPENAI_BASE_URL })
      : null;
    this.fluxionAnthropicClient = trimmed && this.fluxionProtocol === 'anthropic'
      ? new Anthropic({ apiKey: trimmed, baseURL: FLUXION_ANTHROPIC_BASE_URL })
      : null;
    this.textHealth.delete('fluxion');
    this.visionHealth.delete('fluxion');
    console.log(`[LLMHelper] Fluxion API Key ${trimmed ? `updated (${this.fluxionProtocol} protocol)` : 'cleared'}.`);
  }

  /** True when a Fluxion client exists for the selected protocol. */
  private hasFluxionCredential(): boolean {
    return !!(this.fluxionOpenAIClient || this.fluxionAnthropicClient);
  }

  /**
   * Configure AgentRouter. One key, BOTH clients: the protocol is a property of
   * the MODEL here (agentRouterProtocolFor — Claude and DeepSeek on
   * /v1/messages, the rest on /v1/chat/completions), so unlike setFluxionConfig there is no protocol
   * argument and nothing for the user to choose. Both clients carry the
   * client-identity header; see AGENTROUTER_CLIENT_HEADERS for what it is and
   * whose decision it was.
   */
  public setAgentRouterApiKey(apiKey: string) {
    const trimmed = (apiKey || '').trim();
    this.agentrouterApiKey = trimmed || null;
    const clients = trimmed ? createAgentRouterClients(trimmed) : null;
    this.agentrouterOpenAIClient = clients?.openai ?? null;
    this.agentrouterAnthropicClient = clients?.anthropic ?? null;
    this.textHealth.delete('agentrouter');
    this.visionHealth.delete('agentrouter');
    console.log(`[LLMHelper] AgentRouter API Key ${trimmed ? 'updated' : 'cleared'}.`);
  }

  /** True when AgentRouter is configured and not switched off (both clients are built together). */
  private hasAgentRouterCredential(): boolean {
    return !!(this.agentrouterOpenAIClient && this.agentrouterAnthropicClient);
  }

  /**
   * Configure the LiteLLM proxy. baseURL is required (the proxy location);
   * apiKey is the optional virtual/master key (`sk-...`). A keyless local
   * proxy is supported by sending no Authorization header — represented here
   * as a "dummy" SDK key (the OpenAI SDK requires a non-empty apiKey, but a
   * keyless proxy ignores it). When auth is enabled on the proxy, the real
   * key MUST be supplied or every request 401s. maxTokens is the optional
   * MANUAL output-ceiling override (clamped); 0/undefined → Auto mode, which
   * resolves each model's budget from the proxy's /model/info.
   */
  public setLitellmConfig(apiKey: string, baseURL: string, maxTokens?: number) {
    const trimmedURL = (baseURL || '').trim();
    this.visionHealth.delete('litellm'); // new config → its selection leads again at once
    if (!trimmedURL) {
      this.litellmApiKey = null;
      this.litellmClient = null;
      this.litellmBaseURL = "http://localhost:4000/v1";
      this.litellmMaxTokens = null;
      this.litellmModelBudgets.clear();
      this.litellmModelBudgetsFetchedAt = 0;
      console.log("[LLMHelper] LiteLLM config cleared.");
      return;
    }
    this.litellmApiKey = (apiKey || '').trim() || null;
    this.litellmBaseURL = trimmedURL;
    const n = Number(maxTokens);
    this.litellmMaxTokens = (Number.isFinite(n) && n > 0)
      ? Math.min(LITELLM_MAX_TOKENS_MAX, Math.max(LITELLM_MAX_TOKENS_MIN, Math.floor(n)))
      : null; // Auto
    // Config changed → budgets may belong to a different proxy. Refetch lazily.
    this.litellmModelBudgets.clear();
    this.litellmModelBudgetsFetchedAt = 0;
    this.litellmClient = new OpenAI({ apiKey: this.litellmApiKey || "dummy", baseURL: trimmedURL });
    console.log(`[LLMHelper] LiteLLM client initialized with base URL: ${trimmedURL}, max_tokens: ${this.litellmMaxTokens ?? 'auto'}`);
  }

  /**
   * Refresh the per-model output-budget cache from the proxy's /model/info.
   * LiteLLM's registry exposes max_output_tokens (and max_tokens as a legacy
   * alias) per model. Failures are silent — Auto mode then falls back to the
   * default budget, never blocking a chat request. Concurrent callers share
   * one in-flight fetch.
   */
  /** Per-model INPUT ceilings from LiteLLM /model/info, when the proxy reports
   *  them. Empty is the normal case for proxies that do not expose it, and
   *  means "no extra cap" — never "cap at zero". */
  private litellmModelInputCaps = new Map<string, number>();

  private async refreshLitellmModelBudgets(): Promise<void> {
    if (Date.now() - this.litellmModelBudgetsFetchedAt < LITELLM_MODEL_INFO_TTL_MS) return;
    if (this.litellmModelBudgetsFetch) return this.litellmModelBudgetsFetch;

    // The proxy this fetch belongs to. `setLitellmConfig` can repoint the app
    // mid-flight; without this tag the OLD proxy's reply lands in the (already
    // cleared) cache and stamps fetchedAt, pinning another host's output ceilings
    // for the whole 5-minute TTL.
    const issuedForBaseURL = this.litellmBaseURL;
    this.litellmModelBudgetsFetch = (async () => {
      try {
        // /model/info lives at the proxy ROOT (and also under /v1/) — strip a
        // trailing /v1 so both base-URL styles users enter work.
        const root = this.litellmBaseURL.replace(/\/+$/, '').replace(/\/v1$/, '');
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (this.litellmApiKey) headers['Authorization'] = `Bearer ${this.litellmApiKey}`;
        const resp = await fetch(`${root}/model/info`, { method: 'GET', headers, signal: AbortSignal.timeout(5000) });
        if (!resp.ok) return;
        const data: any = await resp.json();
        const fresh = new Map<string, number>();
        const freshInput = new Map<string, number>();
        const freshVision = new Map<string, boolean>();
        for (const entry of (data?.data || [])) {
          const name = entry?.model_name;
          // Only `true` is trustworthy: absence and `false` also mean the admin
          // never set it (LiteLLM docs, model_info.supports_vision).
          if (name && entry?.model_info?.supports_vision === true) freshVision.set(name, true);
          const budget = Number(entry?.model_info?.max_output_tokens ?? entry?.model_info?.max_tokens);
          if (name && Number.isFinite(budget) && budget > 0) fresh.set(name, Math.floor(budget));
          // INPUT ceiling, which this fetch used to discard.
          //
          // Nothing in the app capped the prompt for a gateway-routed model: a
          // proxied id resolves to the full 'cloud' tier (deliberately — the
          // size in a name says nothing about where the model RUNS), and
          // fitContextForCurrentModel then returns early for anything at or
          // above 100k. So `litellm/…/llama-3.1-8b-instant` — a small model
          // behind a proxy being the common LiteLLM deployment — received a
          // cloud-sized prompt and either 400d or silently truncated upstream.
          //
          // The proxy already answers this question authoritatively, which is
          // strictly better than either guessing from the name or assuming the
          // ceiling is enormous. Absent or unparseable leaves today's behaviour
          // exactly as it was.
          const inputCap = Number(entry?.model_info?.max_input_tokens);
          if (name && Number.isFinite(inputCap) && inputCap > 0) freshInput.set(name, Math.floor(inputCap));
        }
        if (this.litellmBaseURL !== issuedForBaseURL) {
          console.log('[LLMHelper] LiteLLM /model/info reply discarded — the proxy was repointed while it was in flight.');
          return;
        }
        this.litellmModelBudgets = fresh;
        this.litellmModelInputCaps = freshInput;
        getVisionCapabilityStore().replaceProviderAnswers('litellm', normalizeVisionBaseURL(issuedForBaseURL), freshVision);
        console.log(`[LLMHelper] LiteLLM /model/info: cached budgets for ${fresh.size} model(s) `
          + `(${freshInput.size} with an input ceiling)`);
      } catch {
        // Proxy may not expose /model/info (older versions, auth) — Auto falls
        // back to the default budget; the user can always set a manual value.
      } finally {
        // Stamp on failure too (negative cache): without this, a proxy lacking
        // /model/info would add a fetch attempt — up to 5s — to EVERY request.
        // Never stamp for a proxy we are no longer pointed at, or the repoint's
        // deliberate cache reset is undone and the new proxy is never queried.
        if (this.litellmBaseURL === issuedForBaseURL) {
          this.litellmModelBudgetsFetchedAt = Date.now();
        }
        this.litellmModelBudgetsFetch = null;
      }
    })();
    return this.litellmModelBudgetsFetch;
  }

  /**
   * Effective max_tokens for a proxied model. Manual override wins; otherwise
   * the /model/info budget for this model; otherwise the default. Clamped.
   */
  private async resolveLitellmMaxTokens(litellmModel: string): Promise<number> {
    if (this.litellmMaxTokens !== null) return this.litellmMaxTokens; // manual override
    await this.refreshLitellmModelBudgets();
    const budget = this.litellmModelBudgets.get(litellmModel) ?? LITELLM_DEFAULT_MAX_OUTPUT_TOKENS;
    return Math.min(LITELLM_MAX_TOKENS_MAX, Math.max(LITELLM_MAX_TOKENS_MIN, budget));
  }

  /**
   * Point the app at a 9Router instance.
   *
   * The BASE URL is the presence gate, not the key — 9Router's own
   * REQUIRE_API_KEY defaults to false, so a stock local install is legitimately
   * keyless and the OpenAI SDK's non-empty-apiKey requirement is satisfied with
   * a dummy. A remote or hardened instance DOES require the real key, and its
   * /v1 POST routes 401 without one even though every GET answers openly.
   */
  public setNinerouterConfig(apiKey: string, baseURL: string, maxTokens?: number, thinking?: string | null) {
    const trimmedURL = (baseURL || '').trim();
    this.visionHealth.delete('ninerouter'); // new config → its selection leads again at once
    if (!trimmedURL) {
      this.ninerouterApiKey = null;
      this.ninerouterClient = null;
      this.ninerouterBaseURL = "http://localhost:20128/v1";
      this.ninerouterMaxTokens = null;
      this.ninerouterThinking = null;
      this.ninerouterModelBudgets.clear();
      this.ninerouterModelInputCaps.clear();
      this.ninerouterVisionModels.clear();
      this.ninerouterModelsFetchedAt = 0;
      console.log("[LLMHelper] 9Router config cleared.");
      return;
    }
    this.ninerouterApiKey = (apiKey || '').trim() || null;
    this.ninerouterBaseURL = trimmedURL;
    const n = Number(maxTokens);
    this.ninerouterMaxTokens = (Number.isFinite(n) && n > 0)
      ? Math.min(NINEROUTER_MAX_TOKENS_MAX, Math.max(NINEROUTER_MAX_TOKENS_MIN, Math.floor(n)))
      : null; // Auto
    this.ninerouterThinking = (thinking || '').trim() || null;
    // Repointed → the cached budgets describe a different instance's catalogue.
    this.ninerouterModelBudgets.clear();
    this.ninerouterModelInputCaps.clear();
    this.ninerouterVisionModels.clear();
    this.ninerouterModelsFetchedAt = 0;
    this.ninerouterClient = new OpenAI({ apiKey: this.ninerouterApiKey || "dummy", baseURL: trimmedURL });
    console.log(`[LLMHelper] 9Router client initialized with base URL: ${trimmedURL}, max_tokens: ${this.ninerouterMaxTokens ?? 'auto'}`);
  }

  /** The stable per-process `x-opencode-session` (see the field's comment). */
  private opencodeSessionHeader(): string {
    if (!this.opencodeSession) this.opencodeSession = `natively-${randomUUID()}`;
    return this.opencodeSession
  }

  /**
   * `Natively/<version>`: the product user agent OpenCode's Go tier asks
   * clients to send instead of the SDK's generic one. Read from the running
   * app, so it cannot drift from the release; `dev` outside Electron (the
   * smoke scripts run under plain Node).
   */
  private opencodeUserAgent(): string {
    let version = '';
    try { version = String(require('electron')?.app?.getVersion?.() || ''); } catch { /* not under Electron */ }
    return `Natively/${version || 'dev'}`;
  }

  /**
   * Point the app at OpenCode Console inference.
   *
   * Two clients, because one key serves four protocols: the OpenAI SDK speaks
   * chat.completions and responses against `.../openai/v1`, and the Anthropic
   * SDK speaks messages against `.../anthropic`. Gemini is a raw fetch, so it
   * needs no client at all.
   *
   * `meta` replaces the whole routing map (see setOpencodeModelMeta).
   */
  public setOpencodeConfig(apiKey: string, meta?: Record<string, OpencodeModelMeta>, goAccess?: OpencodeGoAccess) {
    const trimmed = (apiKey || '').trim();
    // What the caller persisted for THIS key; a new key starts unknown.
    this.opencodeGoAccess = trimmed && (goAccess === 'yes' || goAccess === 'no') ? goAccess : 'unknown';
    // Fresh key → retry immediately; skip any auth cooldown opened for the old one.
    this.textHealth.delete('opencode');
    this.visionHealth.delete('opencode');
    this.opencodeApiKey = trimmed || null;
    // Headers Go requires, harmless everywhere else: the session id lets it
    // route and cache, and the product user agent is what it asks clients to
    // send instead of the SDK's generic one.
    const opencodeHeaders = {
      'x-opencode-session': this.opencodeSessionHeader(),
      'User-Agent': this.opencodeUserAgent(),
    };
    this.opencodeOpenAIClient = trimmed
      ? new OpenAI({ apiKey: trimmed, baseURL: OPENCODE_OPENAI_BASE, defaultHeaders: opencodeHeaders })
      : null;
    this.opencodeAnthropicClient = trimmed
      ? new Anthropic({ apiKey: trimmed, baseURL: OPENCODE_ANTHROPIC_BASE, defaultHeaders: opencodeHeaders })
      : null;
    this._opencodeOpenAIClients = new Map();
    this._opencodeAnthropicClients = new Map();
    this.setOpencodeModelMeta(meta);
    console.log(
      trimmed
        ? `[LLMHelper] OpenCode clients initialized (${Object.keys(this.opencodeModelMeta).length} model(s) in the routing map)`
        : '[LLMHelper] OpenCode config cleared.',
    );
  }

  /**
   * The OpenAI-shaped client for a model's own base.
   *
   * The catalogue names the base per model, and for a Go key that base is
   * `https://opencode.ai/inference/go/openai/v1` rather than the paid one.
   * `withOptions` keeps the credential and the session headers and swaps only
   * the URL; the result is cached because a meeting asks dozens of questions.
   */
  private opencodeOpenAIFor(baseUrl?: string): OpenAI | null {
    const primary = this.opencodeOpenAIClient;
    if (!primary) return null;
    const base = (baseUrl || OPENCODE_OPENAI_BASE).replace(/\/+$/, '');
    if (base === OPENCODE_OPENAI_BASE) return primary;
    if (!this._opencodeOpenAIClients) this._opencodeOpenAIClients = new Map();
    const cached = this._opencodeOpenAIClients.get(base);
    if (cached) return cached;
    const client = primary.withOptions({ baseURL: base });
    this._opencodeOpenAIClients.set(base, client);
    return client;
  }

  private opencodeAnthropicFor(baseUrl?: string): Anthropic | null {
    const primary = this.opencodeAnthropicClient;
    if (!primary) return null;
    const base = (baseUrl || OPENCODE_ANTHROPIC_BASE).replace(/\/+$/, '');
    if (base === OPENCODE_ANTHROPIC_BASE) return primary;
    if (!this._opencodeAnthropicClients) this._opencodeAnthropicClients = new Map();
    const cached = this._opencodeAnthropicClients.get(base);
    if (cached) return cached;
    const client = primary.withOptions({ baseURL: base });
    this._opencodeAnthropicClients.set(base, client);
    return client;
  }

  /**
   * Replace the routing map — and only the map: no client is rebuilt and no
   * health cooldown is cleared.
   *
   * The catalogue is the authority for which protocol serves a model, which
   * base URL (pay-as-you-go or Go) it is sent to, whether it reads images and
   * what its output ceiling is. Every path that re-reads the catalogue (key
   * save, the card's Refresh, the cold-start fetch, the background refresh)
   * calls this, so the next turn routes on what the catalogue says now — not on
   * what it said at boot.
   *
   * An empty or absent map means "no catalogue yet" and falls back to the
   * presets — never to a previous workspace's map, whose base URLs and model
   * ids are exactly the stale data this provider cannot afford.
   */
  public setOpencodeModelMeta(meta?: Record<string, OpencodeModelMeta>): void {
    this.opencodeModelMeta = meta && Object.keys(meta).length > 0 ? meta : opencodePresetMeta();
  }

  public getOpencodeModelMeta(): Record<string, OpencodeModelMeta> {
    return this.opencodeModelMeta;
  }

  /** Persists a fresh usage-endpoint answer (CredentialsManager), tagged with the key it is about. */
  public setOpencodeGoAccessListener(listener: ((access: OpencodeGoAccess, apiKey: string) => void) | null): void {
    this.opencodeGoAccessListener = listener;
  }

  public getOpencodeGoAccess(): OpencodeGoAccess {
    return this.opencodeGoAccessNow();
  }

  /**
   * Adopt a usage-endpoint answer read with `apiKey`. Ignored when it is about
   * another key (a fetch that outlived a key change) or when it is `unknown`
   * (an unreadable endpoint is not news: keep what we knew).
   */
  public setOpencodeGoAccess(access: OpencodeGoAccess, apiKey: string): void {
    if (access !== 'yes' && access !== 'no') return;
    if (!apiKey || apiKey.trim() !== this.opencodeApiKey) return;
    this.opencodeGoAccess = access;
  }

  private opencodeGoAccessNow(): OpencodeGoAccess {
    const v = this.opencodeGoAccess;
    return v === 'yes' || v === 'no' ? v : 'unknown';
  }

  /** The usage-endpoint read itself. A method so tests can replace it. */
  private opencodeProbeGo(apiKey: string): Promise<OpencodeGoAccess> {
    return probeOpencodeGoAccess(apiKey, { timeoutMs: 5000 });
  }

  /**
   * Re-read the key's Go access because a route refusal suggests the stored
   * answer is stale (a lapsed subscription, a new one, a first turn before any
   * catalogue). At most one read per key per 30 s, shared by concurrent turns.
   * A definite answer for the key still in use is adopted and persisted.
   */
  private async refreshOpencodeGoAccess(keyAtStart: string | null): Promise<OpencodeGoAccess> {
    if (!keyAtStart) return this.opencodeGoAccessNow();
    const now = Date.now();
    const cached = this.opencodeGoProbe;
    // Concurrent turns share one read. A definite answer is adopted below, so
    // only a refusal brings us back here; an unreadable endpoint is not asked
    // again for 5 minutes, so it cannot add its timeout to every turn.
    const fresh0 = cached && cached.key === keyAtStart && now - cached.at < (cached.unknown ? 300_000 : 30_000);
    const probe = fresh0
      ? cached!.result
      : this.opencodeProbeGo(keyAtStart).catch(() => 'unknown' as OpencodeGoAccess);
    if (!fresh0) {
      const entry: { key: string; at: number; result: Promise<OpencodeGoAccess>; unknown?: boolean } = { key: keyAtStart, at: now, result: probe };
      this.opencodeGoProbe = entry;
      void probe.then((r) => { if (r === 'unknown') entry.unknown = true; });
    }
    const fresh = await probe;
    if (fresh === 'unknown' || keyAtStart !== this.opencodeApiKey) return fresh;
    if (fresh !== this.opencodeGoAccessNow()) {
      this.opencodeGoAccess = fresh;
      console.log(`[OpenCode] Go access re-read for this key: ${fresh}`);
      try { this.opencodeGoAccessListener?.(fresh, keyAtStart); } catch (e: any) {
        console.warn('[OpenCode] could not persist Go access:', e?.message);
      }
    }
    return fresh;
  }

  /**
   * Refresh the per-model budget cache from 9Router's /v1/models.
   *
   * ONE fetch, where LiteLLM needs two: 9Router returns per-model capabilities
   * and token limits on the model list itself, as `context_length` /
   * `max_completion_tokens` at the top level and `capabilities.contextWindow` /
   * `capabilities.maxOutput` nested. Both are read, top level first, because
   * 9Router emits the snake_case pair precisely so that clients which do not
   * recurse into nested objects stop guessing the window from the model name.
   *
   * Failures are silent — Auto then falls back to the default budget and never
   * blocks a question. Concurrent callers share one in-flight fetch.
   */
  private async refreshNinerouterModelCatalogue(): Promise<void> {
    if (Date.now() - this.ninerouterModelsFetchedAt < NINEROUTER_MODELS_TTL_MS) return;
    if (this.ninerouterModelsFetch) return this.ninerouterModelsFetch;

    // The instance this fetch belongs to. setNinerouterConfig can repoint the
    // app mid-flight; without this tag the OLD instance's reply lands in the
    // freshly-cleared cache and stamps fetchedAt, pinning another host's
    // ceilings for the whole TTL.
    const issuedForBaseURL = this.ninerouterBaseURL;
    this.ninerouterModelsFetch = (async () => {
      try {
        // The configured value already ends in /v1 (that is the base URL
        // 9Router's dashboard hands out), but accept a bare root too.
        const root = this.ninerouterBaseURL.replace(/\/+$/, '');
        const url = /\/v1$/.test(root) ? `${root}/models` : `${root}/v1/models`;
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        // Sent when present even though /v1/models answers without it: a
        // hardened instance may well require it, and it costs nothing here.
        if (this.ninerouterApiKey) headers['Authorization'] = `Bearer ${this.ninerouterApiKey}`;
        const resp = await fetch(url, { method: 'GET', headers, signal: AbortSignal.timeout(5000) });
        if (!resp.ok) return;
        const data: any = await resp.json();
        const fresh = new Map<string, number>();
        const freshInput = new Map<string, number>();
        const freshVision = new Set<string>();
        for (const entry of (data?.data || [])) {
          const name = entry?.id;
          // typeof, not truthiness. A numeric id (42) is truthy, becomes a
          // NUMBER key in these string-keyed Maps/Sets, and every later lookup
          // misses silently — the model reads as "no budget" and "not
          // vision-capable" while occupying a cache slot.
          // listNinerouterEmbeddingModels already gets this right.
          if (typeof name !== 'string' || !name) continue;
          // Per-model vision, which no other gateway here can answer. 30 of
          // the 47 models a stock instance serves report true and 17 report
          // false, so this is the difference between routing a screenshot to
          // a model that can read it and burning an attempt on one that
          // cannot.
          if (entry?.capabilities?.vision === true) freshVision.add(name);
          const budget = Number(entry?.max_completion_tokens ?? entry?.capabilities?.maxOutput);
          if (Number.isFinite(budget) && budget > 0) fresh.set(name, Math.floor(budget));
          const inputCap = Number(entry?.context_length ?? entry?.capabilities?.contextWindow);
          if (Number.isFinite(inputCap) && inputCap > 0) freshInput.set(name, Math.floor(inputCap));
        }
        if (this.ninerouterBaseURL !== issuedForBaseURL) {
          console.log('[LLMHelper] 9Router /v1/models reply discarded — the instance was repointed while it was in flight.');
          return;
        }
        this.ninerouterModelBudgets = fresh;
        this.ninerouterModelInputCaps = freshInput;
        this.ninerouterVisionModels = freshVision;
        console.log(`[LLMHelper] 9Router /v1/models: cached budgets for ${fresh.size} model(s) `
          + `(${freshInput.size} with a context window)`);
      } catch {
        // Instance down, unreachable or mid-restart — Auto falls back to the
        // default budget and the user can always set a manual value.
      } finally {
        // Stamp on failure too (negative cache), or an unreachable instance adds
        // up to 5s to EVERY question. Never stamp for an instance we are no
        // longer pointed at, or the repoint's cache reset is silently undone.
        if (this.ninerouterBaseURL === issuedForBaseURL) {
          this.ninerouterModelsFetchedAt = Date.now();
        }
        this.ninerouterModelsFetch = null;
      }
    })();
    return this.ninerouterModelsFetch;
  }

  /**
   * Effective max_tokens for a 9Router-routed model. Manual override wins;
   * otherwise the catalogue's budget for this model; otherwise the default.
   */
  private async resolveNinerouterMaxTokens(ninerouterModel: string): Promise<number> {
    // The refresh runs BEFORE the manual-override return, and that ordering is
    // load-bearing. This is the catalogue's only caller, so returning early
    // meant that choosing a fixed Max Output Tokens in Settings left it
    // permanently unfetched: `ninerouterVisionModels` stayed empty, its
    // "empty means unknown" fallback then answered true for every model, and the
    // per-model vision gate -- the one thing this provider does that LiteLLM
    // cannot -- was silently dead. `ninerouterModelInputCaps` starved with it,
    // so fitContextForCurrentModel never trimmed either.
    //
    // It is TTL-guarded, negative-cached and ~45ms, so running it here is free.
    await this.refreshNinerouterModelCatalogue();
    if (this.ninerouterMaxTokens !== null) return this.ninerouterMaxTokens; // manual override
    const budget = this.ninerouterModelBudgets.get(ninerouterModel) ?? NINEROUTER_DEFAULT_MAX_OUTPUT_TOKENS;
    return Math.min(NINEROUTER_MAX_TOKENS_MAX, Math.max(NINEROUTER_MAX_TOKENS_MIN, budget));
  }

  /**
   * Can this 9Router model read an image?
   *
   * The one place this integration deliberately does NOT copy LiteLLM.
   * LiteLLM's vision builder seats every proxied model as vision-capable and
   * says why: the proxy fronts arbitrary upstreams and "gating on a guess
   * is what produced 'no vision provider configured' for users who had one".
   * That reasoning is sound for LiteLLM, whose /model/info says nothing about
   * modalities. 9Router's /v1/models DOES — `capabilities.vision`, per model,
   * 30 true and 17 false on a stock instance.
   *
   * So: a model the catalogue calls text-only is refused. And the cost of NOT
   * refusing it is worse than a wasted attempt — measured against the live
   * instance, sending an image to a text-only model returns HTTP 200. 9Router
   * does not reject it; the upstream simply answers without having seen it. So
   * the alternative to this gate is not an error the chain can fail over from,
   * it is a confident answer that silently ignored the user's screenshot.
   *
   * But an EMPTY set means the catalogue has not been fetched — cold cache,
   * cleared cache, or the instance down at discovery time — and that is
   * UNKNOWN, never "no". Failing closed there would reproduce LiteLLM's bug
   * exactly.
   */
  private ninerouterModelSupportsVision(modelId: string): boolean {
    if (!this.isNinerouterModel(modelId)) return false;
    return gatewaySeatReadsImages('ninerouter', modelId, this.visionFacts({ provider: 'ninerouter', model: modelId }));
  }

  /**
   * The wire ids this instance's catalogue reports as vision-capable.
   *
   * Exposed because VisionProviderRegistry runs in the main process without a
   * handle on this cache and must answer the same question synchronously — so
   * the IPC discovery path persists this list and the registry reads it back.
   * Empty means the catalogue has not been fetched, which is UNKNOWN.
   */
  public getNinerouterVisionModels(): string[] {
    return [...this.ninerouterVisionModels];
  }

  /**
   * The thinking parameter for a 9Router request, or nothing.
   *
   * `reasoning_effort` is the control 9Router honours across formats —
   * verified live, and monotonic (none < low < medium < high) rather than
   * accepted-and-ignored, which is the OpenRouter `output_dimension` failure
   * this repo has been bitten by before.
   *
   * Sending nothing is deliberate for 'auto': the upstream's own default is
   * not uniformly slow (Gemini varies effort per prompt and was the fastest
   * setting measured), so pinning a level is a user choice rather than a fix.
   *
   * An unrecognised stored value sends NOTHING rather than reaching the
   * wire: settings outlive code, and a stale level must not turn every
   * question into a 400.
   */
  private ninerouterThinkingParam(): { reasoning_effort?: ReasoningEffortValue } {
    const level = (this.ninerouterThinking || '').trim();
    // DEFAULT IS NO THINKING. 9Router's own default reasons hard, and on a
    // free/cheap-tier aggregator that is the difference between a ~1s answer and
    // a multi-second one. 'auto' is the explicit opt-out for users who would
    // rather the model decide — and it is a real choice, not a worse one: Gemini
    // varies its own effort per prompt and was the fastest setting measured.
    //
    // 'none' is sent as canonical INTENT, not as a literal. applyFormat()
    // translates it per backend — disabling where the format supports it, and
    // clamping to the model's floor where it does not (gemini-level has no off,
    // so it lands on minimal). That is why one value is safe across formats.
    if (!level) return { reasoning_effort: NINEROUTER_DEFAULT_THINKING };
    if (level === 'auto') return {};
    // Cast is confined to THIS line on purpose. The OpenAI SDK types
    // reasoning_effort as its own union which does not include 'none' — but
    // 9Router honours 'none' and it is the fastest setting there is (3963ms ->
    // 721ms on gemini-3.5-flash-lite, measured). Casting the whole request
    // instead would destroy the `stream: true` literal that picks the
    // streaming overload, which is how the first attempt at this broke.
    return NINEROUTER_THINKING_LEVELS.includes(level)
      ? { reasoning_effort: level as ReasoningEffortValue }
      // A stale level from an older build falls back to the default rather than
      // to silence, so it keeps the fast path instead of quietly becoming Auto.
      : { reasoning_effort: NINEROUTER_DEFAULT_THINKING };
  }

  /** The wire id: one segment off, never two. `ninerouter/openai/gpt-5` is
   *  `openai/gpt-5` to 9Router, whose catalogue is namespaced by upstream. */
  private ninerouterWireModel(modelId: string): string {
    return (modelId || '').replace(/^ninerouter\//, '');
  }

  public setNativelyKey(key: string | null): void {
    // A new key is a new allowance: a plan bought after the trial ran out must
    // answer at once, not after the trial's refusal stops being remembered.
    // Clearing the key (a trial that ended) keeps it, so later answers still
    // say why there is nothing to answer them.
    if (key && key !== this.nativelyKey) this.nativelyQuota.clear();
    this.nativelyKey = key || null;
    this.resetNativelyRouteHealth(); // fresh key → its selection leads again at once
    console.log(`[LLMHelper] Natively key ${key ? 'set' : 'cleared'}`);
  }

  /** Last server-chosen model reported by the Natively SSE stream (E2E/diagnostics). */
  public getLastProviderModel(): string | null {
    return this.lastProviderModel;
  }

  /** E2E-only: clear the last-reported model so a failed/aborted rep can't be misattributed to the prior rep's model. */
  public resetLastProviderModel(): void {
    this.lastProviderModel = null;
  }

  /**
   * Enable or disable local-only mode.
   * When enabled, cloud providers (Gemini, OpenAI, Claude, Groq) will be blocked.
   * Only local providers (Ollama, custom) can be used.
   */
  public setLocalOnlyMode(enabled: boolean): void {
    this.isLocalOnlyMode = enabled;
    console.log(`[LLMHelper] Local-only mode ${enabled ? 'enabled' : 'disabled'}`);
  }

  public isLocalOnly(): boolean {
    return this.isLocalOnlyMode;
  }

  private hasNatively(): boolean {
    // Switched off in Settings > AI Providers: not a fallback, not a primary.
    // Checked before the E2E escape hatch so a test harness cannot resurrect a
    // provider the user turned off.
    if (this.isProviderDisabled('natively')) return false;
    // E2E: a locally-run backend with NATIVELY_LOCAL_TEST_AUTH accepts the app
    // via the x-natively-local-test header, so the natively provider is usable
    // even without a stored key. Strictly gated behind NATIVELY_E2E=1.
    if (process.env.NATIVELY_E2E === '1' && process.env.NATIVELY_E2E_LOCAL_TEST_TOKEN) return true;
    return !!this.nativelyKey;
  }

  /** Exposes the version manager for lifecycle control (stealth scheduler stop/resume). */
  public getModelVersionManager(): ModelVersionManager {
    return this.modelVersionManager;
  }

  /**
   * Initialize the self-improving model version manager.
   * Should be called after all API keys are configured.
   * Triggers initial model discovery and starts background scheduler.
   */
  public async initModelVersionManager(): Promise<void> {
    this.modelVersionManager.setApiKeys({
      openai: this.openaiApiKey,
      gemini: this.apiKey,
      claude: this.claudeApiKey,
      groq: this.groqApiKey,
    });
    await this.modelVersionManager.initialize();
    console.log(this.modelVersionManager.getSummary());
    // Register this instance for VisionProviderRegistry (vision-first screen pipeline).
    // Registry calls a global accessor instead of constructing its own LLMHelper, so
    // there is exactly one live helper per Electron process with the user's keys/state.
    try {
      (global as any).__nativelyGetLLMHelper = () => this;
    } catch {
      // global isn't writable in some test contexts; ignored.
    }
  }

  // ─── Vision invocation surface (Phase 3 — VisionProviderRegistry) ────────
  //
  // These thin wrappers expose the existing provider implementations to the
  // vision-first fallback chain. The underlying methods are private to avoid
  // accidental misuse from other call sites; the vision pipeline goes through
  // these named entry points so the surface stays auditable.

  public async runVisionRequest(
    providerId: 'natively' | 'openai' | 'claude' | 'gemini_flash_lite' | 'gemini_flash' | 'gemini_pro' | 'groq_scout' | 'custom' | 'litellm' | 'nvidia_nim' | 'openrouter' | 'fluxion' | 'ninerouter' | 'agentrouter' | 'opencode' | 'deepseek' | 'curl' | 'ollama' | 'oauth_model',
    userPrompt: string,
    systemPrompt: string,
    imagePath: string,
    // The calling chain's per-attempt budget and cancellation. Optional so the
    // signature stays back-compatible, but VisionProviderRegistry always passes
    // both — without them the chain's own deadline could not reach the provider
    // and each method's private default silently became the real bound.
    opts?: { signal?: AbortSignal; timeoutMs?: number },
  ): Promise<string> {
    switch (providerId) {
      case 'natively':
        // A screen-understanding extraction is the DENSE, non-streaming case
        // that generateWithNatively's own 8s default explicitly warns is "far
        // too short" — and no caller had ever passed the larger bound it asks
        // for. Hand it the chain's budget so the two agree.
        return this.generateWithNatively(userPrompt, systemPrompt, [imagePath], {
          timeoutMs: opts?.timeoutMs,
          signal: opts?.signal,
        });
      // The model is named explicitly (2026-10-01). With none, both adapters
      // fall back to the SELECTED model of that vendor — so the pre-pass sent
      // the screenshot to a text-only gpt-3.5-turbo whenever one was selected,
      // while the registry labelled the rung `gpt-4o`.
      case 'openai':
        return this.generateWithOpenai(userPrompt, systemPrompt, [imagePath], this.getFixedVisionModels().openai);
      case 'claude':
        return this.generateWithClaude(userPrompt, systemPrompt, [imagePath], this.getFixedVisionModels().claude);
      case 'groq_scout':
        return this.generateWithGroqMultimodal(userPrompt, [imagePath], systemPrompt);
      // OpenAI-compatible gateways. Registered here so ScreenUnderstandingService
      // has a rung to call when a proxy is the user's only configured provider —
      // it had none, and reported "no vision provider" instead.
      case 'litellm':
        return this.generateWithLiteLLM(userPrompt, systemPrompt, [imagePath]);
      case 'nvidia_nim':
        return this.generateWithNvidiaNim(userPrompt, systemPrompt, [imagePath]);
      case 'openrouter':
        return this.generateWithOpenRouter(userPrompt, systemPrompt, [imagePath]);
      case 'fluxion':
        return this.generateWithFluxion(userPrompt, systemPrompt, [imagePath]);
      case 'ninerouter':
        return this.generateWithNinerouter(userPrompt, systemPrompt, [imagePath]);
      case 'agentrouter':
        return this.generateWithAgentRouter(userPrompt, systemPrompt, [imagePath], undefined, opts?.signal);
      case 'opencode': {
        // VisionProviderRegistry seats this rung (only for a selected,
        // image-reading OpenCode model) and hands off here; without this case
        // every screen read through OpenCode threw "unknown providerId".
        // streamWithOpencode returns quietly on abort, so a cancelled read must
        // throw here, or an empty string is stored as the screen's contents.
        // The rung is seated when the vision answer is merely UNKNOWN, while the
        // adapter strips images from a model the catalogue marks text-only.
        // Returning that model's blind answer as the screen's contents would be
        // worse than failing over: refuse, so the chain tries the next rung.
        const meta = this.opencodeMetaFor(this.currentModelId);
        if (meta?.vision === false) {
          throw new Error(`${this.opencodeWireModel(this.currentModelId)} cannot read images on OpenCode`);
        }
        let text = '';
        for await (const piece of this.streamWithOpencode(userPrompt, systemPrompt, [imagePath], opts?.signal)) text += piece;
        if (opts?.signal?.aborted) throw new Error('The OpenCode screen read was cancelled');
        return text;
      }
      // The two selected-only rungs (2026-10-01) reuse the streaming adapters
      // and collect the answer: no second request shape to keep in step, and
      // both adapters keep their own privacy gates (assertOutboundScopes).
      case 'deepseek': {
        let text = '';
        for await (const piece of this.streamWithDeepseek(userPrompt, systemPrompt, this.currentModelId, opts?.signal, [imagePath])) text += piece;
        return text;
      }
      // The after-the-answer screen record, written locally (2026-10-01, Evin's
      // rule). Through streamWithOllama with the resolved vision model — strict,
      // so a failure throws instead of becoming "Error: Failed to stream…" text
      // that would be stored as the screen's contents.
      case 'ollama': {
        const target = this.getOllamaRecordTarget() ?? await this.resolveOllamaRecordTarget();
        if (!target) throw new Error('No local model that reads images is available for the screen record');
        const record = new AbortController();
        const onOuterAbort = () => record.abort();
        if (opts?.signal?.aborted) record.abort();
        opts?.signal?.addEventListener('abort', onOuterAbort, { once: true });
        this.cancelOllamaRecordFor(undefined);
        this.ollamaRecordAbort = record;
        try {
          let text = '';
          for await (const piece of this.streamWithOllama(userPrompt, undefined, systemPrompt, [imagePath], record.signal, target.model, true)) text += piece;
          if (record.signal.aborted) throw new Error('The screen record was cancelled');
          return text;
        } finally {
          opts?.signal?.removeEventListener('abort', onOuterAbort);
          if (this.ollamaRecordAbort === record) this.ollamaRecordAbort = null;
        }
      }
      // The screen record written by Codex or Antigravity when nothing else can
      // read the screenshot (see getOAuthRecordReader). Both adapters throw on
      // failure, so an error is never stored as the screen's contents. Codex
      // runs at low effort on the default tier: the user's own reasoning
      // setting (high, xhigh, flex) is for answers, and a transcription at that
      // effort runs past OAUTH_RECORD_BUDGET_MS every time.
      case 'oauth_model': {
        const reader = this.getOAuthRecordReader();
        if (!reader) throw new Error('No signed-in model can read this screenshot');
        const stream = reader.family === 'codex-cli'
          ? this.streamWithCodexCli(userPrompt, systemPrompt, false, [imagePath], opts?.signal, undefined, { modelReasoningEffort: 'low', serviceTier: 'default' })
          : this.streamWithAntigravity(userPrompt, systemPrompt, [imagePath], opts?.signal, reader.model);
        let text = '';
        for await (const piece of stream) text += piece;
        return text;
      }
      case 'curl': {
        if (!this.activeCurlProvider) throw new Error('No cURL provider selected');
        let text = '';
        for await (const piece of this.streamWithDirectCurl(this.activeCurlProvider, userPrompt, systemPrompt, [imagePath], opts?.signal)) text += piece;
        return text;
      }
      case 'gemini_flash_lite':
      case 'gemini_flash':
      case 'gemini_pro': {
        const fs = await import('node:fs/promises');
        const b64 = await fs.readFile(imagePath, 'base64');
        // Derived, not assumed: ImageOptimizer's format is a per-profile setting
        // (its type already admits webp), so a literal here is a header that can
        // contradict the bytes — the same defect fixed in buildOpenAiImageParts.
        const { imageMimeTypeFromPath } = require('./utils/curlUtils') as typeof import('./utils/curlUtils');
        const contents: any[] = [
          { text: `${systemPrompt}\n\n${userPrompt}` },
          { inlineData: { mimeType: imageMimeTypeFromPath(imagePath), data: b64 } },
        ];
        const modelId = providerId === 'gemini_flash_lite'
          ? GEMINI_FLASH_LITE_MODEL
          : providerId === 'gemini_flash'
            ? GEMINI_FLASH_MODEL
            : GEMINI_PRO_MODEL;
        return this.generateContent(contents, modelId);
      }
      case 'custom': {
        if (!this.customProvider) {
          throw new Error('No custom provider configured');
        }
        return this.executeCustomProvider(
          this.customProvider.curlCommand,
          `${systemPrompt}\n\n${userPrompt}`,
          systemPrompt,
          userPrompt,
          '',
          imagePath,
          this.customProvider.responsePath,
        );
      }
      default:
        throw new Error(`runVisionRequest: unknown providerId ${providerId}`);
    }
  }

  /**
   * Each vendor's FIXED vision model, as the screen pre-pass uses it: the
   * version manager's current tier 1, else the built-in model. The pre-pass
   * does not use the selected model (Evin, 2026-10-01: it runs before the
   * answer inside a 6 s budget, and the selected model reads the screenshot in
   * the answer itself).
   */
  public getFixedVisionModels(): { openai: string; claude: string } {
    let tiers: Array<{ family: ModelFamily; tier1: string }> = [];
    try { tiers = this.modelVersionManager.getAllVisionTiers(); } catch { /* not ready: the built-ins */ }
    const tier1 = (family: ModelFamily) => tiers.find(t => t.family === family)?.tier1;
    return { openai: tier1(ModelFamily.OPENAI) || OPENAI_MODEL, claude: tier1(ModelFamily.CLAUDE) || CLAUDE_MODEL };
  }

  /**
   * Read-only accessor for the active custom provider — used by VisionProviderRegistry
   * to decide whether the provider is configured and whether multimodal is enabled.
   */
  public getActiveCustomProvider(): CustomProvider | null {
    return this.customProvider;
  }

  /** The cURL provider currently selected, for the same registry (2026-10-01). */
  public getActiveCurlProvider(): CurlProvider | null {
    return this.activeCurlProvider;
  }

  /**
   * Scrub all API keys from memory to minimize exposure window.
   * Called on app quit.
   */
  public scrubKeys(): void {
    this.apiKey = null;
    this.groqApiKey = null;
    this.openaiApiKey = null;
    this.claudeApiKey = null;
    this.deepseekApiKey = null;
    this.litellmApiKey = null;
    this.nativelyKey = null;
    this.client = null;
    this.groqClient = null;
    this.openaiClient = null;
    this.claudeClient = null;
    this.deepseekClient = null;
    this.litellmClient = null;
    this.opencodeOpenAIClient = null;
    this.opencodeAnthropicClient = null;
    this.opencodeApiKey = null;
    if (this._opencodeOpenAIClients) this._opencodeOpenAIClients.clear();
    if (this._opencodeAnthropicClients) this._opencodeAnthropicClients.clear();
    // Destroy rate limiters
    if (this.rateLimiters) {
      Object.values(this.rateLimiters).forEach(rl => rl.destroy());
    }
    // Stop model version manager background scheduler
    this.modelVersionManager.stopScheduler();
    console.log('[LLMHelper] Keys scrubbed from memory');
  }

  public setGroqFastTextMode(enabled: boolean) {
    this.groqFastTextMode = enabled;
    console.log(`[LLMHelper] Fast Mode: ${enabled}`);
  }

  public getGroqFastTextMode(): boolean {
    return this.groqFastTextMode;
  }

  public setCodexCliConfig(config: Partial<CodexCliConfig>) {
    this.codexCliConfig = CodexCliService.normalizeConfig(config);
    console.log(`[LLMHelper] Codex CLI ${this.codexCliConfig.enabled ? 'enabled' : 'disabled'} with model: ${this.codexCliConfig.model}`);
  }

  public getCodexCliConfig(): CodexCliConfig {
    return this.codexCliConfig;
  }

  public getAiResponseLanguage(): string {
    return this.aiResponseLanguage;
  }

  // --- Model Type Checkers ---
  private isOpenAiModel(modelId: string): boolean {
    // Groq hosts OpenAI's open-weight models under 'openai/gpt-oss-…', so the
    // bare "openai" substring matched them and routed the picker's new Groq
    // models to api.openai.com (404 model_not_found on every turn — code-
    // review 2026-08-23). Excluding Groq-hosted ids HERE fixes every dispatch
    // site at once, independent of branch ordering.
    if (this.isGroqModel(modelId)) return false;
    // Same reasoning, one gateway further. Fluxion ids are BARE vendor ids
    // behind a routing prefix (`fluxion/gpt-5.5`, `fluxion/claude-opus-5`), so
    // without this line every `fluxion/gpt-*` id would be claimed by the
    // startsWith("gpt-") test below and billed to the user's own OpenAI key.
    // Excluding it here covers the non-streaming cascade, the streaming cascade
    // and the direct-assist chain at once, so none of them depends on branch
    // order staying correct.
    if (this.isFluxionModel(modelId)) return false;
    // Third gateway, same line of defence, and the one that needs it most
    // literally: 9Router's catalogue IS vendor-namespaced, so
    // `ninerouter/openai/gpt-5` satisfies BOTH the startsWith("gpt-") test
    // (no) and the includes("openai") catch-all (yes) below. Without this the
    // request goes to api.openai.com on the user's own key and answers
    // perfectly, which is what makes it so hard to see.
    if (this.isNinerouterModel(modelId)) return false;
    // Fourth gateway, Fluxion's shape exactly: `agentrouter/gpt-6-astra` is
    // the vendor's own id behind a prefix. startsWith("gpt-") cannot see it
    // today, but includes("openai") would claim any id that ever carries the
    // word, so exclude it here like the others rather than rely on luck.
    if (this.isAgentRouterModel(modelId)) return false;
    // Fifth gateway, and the most dangerous of the group: OpenCode's ids are
    // the vendors' OWN (`opencode/gpt-6.1-sol`, `opencode/claude-sonnet-5-5`,
    // `opencode/gemini-3.8-flash`), so every predicate below would claim one.
    if (this.isOpencodeModel(modelId)) return false;
    // isOpenAiModelId covers bare o-series ids (`o3`, `o4-mini`) and `chatgpt-*`,
    // which the fetcher admits and the old `gpt- | o1- | o3-` list did not route.
    return isOpenAiModelId(modelId) || modelId.includes("openai");
  }

  private isClaudeModel(modelId: string): boolean {
    // `fluxion/claude-opus-5` is byte-identical to the Anthropic id once the
    // prefix is gone, so the prefix is the ONLY thing separating a Fluxion
    // Claude request from one billed to the user's Anthropic key.
    if (this.isFluxionModel(modelId)) return false;
    // Same for AgentRouter, which resells claude-opus-5 and claude-opus-4-8.
    if (this.isAgentRouterModel(modelId)) return false;
    // Same for OpenCode, which resells the real Claude ids.
    if (this.isOpencodeModel(modelId)) return false;
    return modelId.startsWith("claude-");
  }

  private isDeepseekModel(modelId: string): boolean {
    if (this.isOpencodeModel(modelId)) return false;
    return isDeepseekModelId(modelId);
  }

  private isLiteLLMModel(modelId: string): boolean {
    return !!modelId && modelId.startsWith("litellm/");
  }

  /**
   * MUST be tested before isOpenAiModel/isGroqModel/isGeminiModel everywhere it
   * is used — and, because that is easy to get wrong once and never notice,
   * isOpenAiModel excludes it directly rather than relying on branch order.
   *
   * 9Router ids are vendor-namespaced (`ninerouter/openai/gpt-5`,
   * `ninerouter/gemini/gemini-3.6-flash`, `ninerouter/cc/claude-opus-5`), so the
   * vendor segment inside the id is a live match for that vendor's own
   * predicate. Classified late, a 9Router turn is answered by — and billed to —
   * the user's real OpenAI/Gemini key, and neither the request nor the answer
   * looks wrong anywhere in the trace.
   *
   * The internal id is `ninerouter`, never `9router`: the latter is not a legal
   * JavaScript identifier, and CredentialsManager builds its preferred-model key
   * by interpolation (`${provider}PreferredModel`). "9Router" is the display
   * name everywhere a user can see one.
   */
  private isNinerouterModel(modelId: string): boolean {
    return !!modelId && modelId.startsWith('ninerouter/');
  }

  /**
   * OpenCode — the FOURTH id-collision gateway, and the one with the widest
   * overlap: its paid catalogue contains `claude-sonnet-5-5`, `gpt-6.1-sol`,
   * `gemini-3.8-flash`, `deepseek-v4.1-flash` and `grok-4.7`, which are the
   * vendors' own ids (or close enough that the vendor predicates claim them).
   *
   * `opencode/` is the only thing separating them. Drop it and the request
   * succeeds against the user's real Anthropic/OpenAI/Gemini/DeepSeek/xAI
   * key, with a perfectly good answer and nothing in the logs to notice. Every
   * vendor predicate below excludes it directly, so no dispatch site depends on
   * branch order staying correct — but the branches themselves still test this
   * FIRST, because the answer is cheap and the failure is silent.
   */
  private isOpencodeModel(modelId: string): boolean {
    return !!modelId && modelId.startsWith('opencode/');
  }

  /** `opencode/claude-sonnet-5-5` → `claude-sonnet-5-5` (one segment: bare ids). */
  private opencodeWireModel(modelId: string): string {
    return this.isOpencodeModel(modelId) ? modelId.slice('opencode/'.length) : modelId;
  }

  /** The catalogue entry for a routed or bare id, or undefined before a fetch. */
  private opencodeMetaFor(modelId: string): OpencodeModelMeta | undefined {
    return this.opencodeModelMeta[this.opencodeWireModel(modelId)];
  }

  /**
   * Presence gate: a key AND a live client.
   *
   * Reads the GETTERS, not the `_` fields: the getters are the live
   * disabled-provider guard, so a provider switched off in Settings must fail
   * this test at the dispatch branch rather than be constructed and then
   * refused at the adapter.
   */
  private hasOpencodeCredential(): boolean {
    return !!this.opencodeApiKey && (!!this.opencodeOpenAIClient || !!this.opencodeAnthropicClient);
  }

  /** The screenshot seat's per-model answer, from the catalogue or a saved test. */
  private opencodeModelSupportsVision(modelId: string): boolean {
    return gatewaySeatReadsImages('opencode', modelId, this.visionFacts({ provider: 'opencode', model: modelId }));
  }

  /**
   * The base system prompt for an OpenCode model.
   *
   * This provider is not one vendor: the same key answers on the OpenAI, Claude
   * and Gemini protocols. The prompt families differ in the formatting contract
   * they assume, so the protocol — not the provider name — picks the default.
   * A caller's explicit override always wins.
   */
  private opencodeDefaultSystemPrompt(modelId: string): string {
    // The protocol of the route tried FIRST: on Go, minimax-m3 and qwen3.8-max
    // are Messages models while their pay-as-you-go entries are Chat
    // Completions, so the paid entry would pick the wrong prompt family.
    const family = opencodeRoutes(this.opencodeWireModel(modelId), this.opencodeMetaFor(modelId), this.opencodeGoAccessNow())[0]?.api
      ?? resolveOpencodeFamily(modelId, this.opencodeMetaFor(modelId));
    if (family === 'messages') return CLAUDE_SYSTEM_PROMPT;
    if (family === 'generate-content') return HARD_SYSTEM_PROMPT;
    return OPENAI_SYSTEM_PROMPT;
  }

  private isNvidiaNimModel(modelId: string): boolean { return !!modelId && modelId.startsWith('nvidia_nim/'); }
  /**
   * MUST be tested before isGroqModel/isOpenAiModel everywhere it is used.
   * OpenRouter ids are vendor-namespaced, so `openrouter/openai/gpt-oss-120b`
   * matches Groq's catalogue and the OpenAI `includes('openai')` catch-all —
   * whichever ran first would route an OpenRouter model to the wrong client and
   * bill the wrong key.
   */
  private isOpenRouterModel(modelId: string): boolean { return !!modelId && modelId.startsWith('openrouter/'); }

  /**
   * MUST be tested before isClaudeModel/isOpenAiModel/the gemini and deepseek
   * branches everywhere it is used — and unlike OpenRouter the danger here is
   * not a look-alike but an EXACT match. Fluxion resells the real vendors, so
   * its catalogue ids (`claude-opus-5`, `gpt-5.5`, `gemini-3.1-pro`,
   * `deepseek-v4-flash-0731`) are byte-identical to the ids Natively already
   * ships as its own defaults. `fluxion/` is the only thing that separates
   * them; drop it and the request silently succeeds against the WRONG vendor's
   * key, with a perfectly good answer and nothing in the logs to notice.
   */
  private isFluxionModel(modelId: string): boolean { return !!modelId && modelId.startsWith('fluxion/'); }

  /**
   * `fluxion/claude-opus-5` → `claude-opus-5`. Strips exactly ONE segment,
   * which for Fluxion is both the wire id AND the capability id — its ids are
   * bare, so there is no vendor segment underneath. This is why
   * stripProviderRoutingPrefix() can be used on a Fluxion id but NOT on an
   * OpenRouter one (which needs two segments gone for capabilities and one for
   * the wire). Deliberately does not use a regex replace on the whole string:
   * only the leading prefix may be removed.
   */
  private fluxionWireModel(modelId: string): string {
    return this.isFluxionModel(modelId) ? modelId.slice('fluxion/'.length) : modelId;
  }

  /**
   * MUST be tested before every vendor predicate, for Fluxion's reason: an
   * AgentRouter id is the vendor's own (`agentrouter/claude-opus-5`,
   * `agentrouter/deepseek-v4-flash`), so dropping the prefix bills the user's
   * real Anthropic/OpenAI/DeepSeek key and answers perfectly. The wire strip is
   * agentRouterWireModel() — one segment, like Fluxion.
   */
  private isAgentRouterModel(modelId: string): boolean { return isAgentRouterModelId(modelId); }

  /**
   * Does the selected AgentRouter model read images? From the capability table
   * (the prefix is a routing prefix there). All four live models do — measured
   * 2026-09-30 with a test screenshot through AgentRouter: claude-opus-5,
   * claude-opus-4-8, deepseek-v4-flash (an AgentRouter-scoped entry, since
   * DIRECT DeepSeek stays text-only) and gpt-6-astra (the gpt-6 family entry).
   * Before those entries existed, a screenshot on the default DeepSeek model
   * failed outright for an AgentRouter-only user. Gates the vision seat and the
   * primary path; a future text-only model is still kept away from screenshots.
   */
  private agentRouterModelSupportsVision(modelId: string): boolean {
    return gatewaySeatReadsImages('agentrouter', modelId, this.visionFacts({ provider: 'agentrouter', model: modelId }));
  }

  /**
   * NVIDIA NIM output ceiling.
   *
   * Unlike LiteLLM (whose /model/info exposes a per-model budget, see
   * resolveLitellmMaxTokens), NVIDIA's /v1/models returns only id/object/
   * created/owned_by — there is no ceiling to look up. The model list is
   * fetched wholesale from the catalogue, so the user can select a model whose
   * ceiling is below this default, and a fixed max_tokens then 400s EVERY
   * request for that model with no path to recovery.
   *
   * So: ask for NVIDIA_NIM_MAX_OUTPUT_TOKENS, and if the server rejects the
   * request because of it, retry once letting the server apply the model's own
   * default. Message-shape-agnostic on purpose — it keys off the 400 plus a
   * mention of the parameter, not off one vendor phrasing.
   */
  private isNvidiaNimMaxTokensRejection(error: any): boolean {
    const status = error?.status ?? error?.response?.status;
    if (status !== 400 && status !== 422) return false;
    const text = [
      error?.message,
      error?.error?.message,
      error?.response?.data?.message,
      error?.response?.data?.detail,
      typeof error?.response?.data?.error === 'string' ? error.response.data.error : error?.response?.data?.error?.message,
    ].filter(Boolean).join(' ').toLowerCase();
    return text.includes('max_tokens') || text.includes('max tokens') || text.includes('maximum tokens');
  }

  /**
   * Run an NVIDIA NIM completion, dropping max_tokens and retrying once if the
   * model's ceiling is lower than what we asked for.
   */
  private async createNvidiaNimCompletion(request: any, options?: any): Promise<any> {
    const client = this.nvidiaNimClient;
    if (!client) throw new Error('NVIDIA NIM client not initialized');
    try {
      return await client.chat.completions.create({ ...request, max_tokens: NVIDIA_NIM_MAX_OUTPUT_TOKENS }, options);
    } catch (error: any) {
      if (!this.isNvidiaNimMaxTokensRejection(error)) throw error;
      console.warn(`[LLMHelper] NVIDIA NIM rejected max_tokens=${NVIDIA_NIM_MAX_OUTPUT_TOKENS} for ${request?.model}; retrying with the model's own ceiling`);
      return await client.chat.completions.create(request, options);
    }
  }

  /**
   * The output cap sent to DeepSeek: its real ceiling (393,216) held to the
   * app's shared one, MAX_OUTPUT_TOKENS (65,536) — Evin's choice 2026-09-30:
   * room for any realistic answer, including the long code answers the old
   * 8,192 truncated, without letting a model stuck in a loop stream for minutes.
   */
  private getDeepseekMaxOutput(_modelId: string): number {
    return Math.min(DEEPSEEK_MAX_OUTPUT_TOKENS, MAX_OUTPUT_TOKENS);
  }

  /**
   * Per-model max output token ceiling. Anthropic rejects max_tokens above the model's
   * limit with a 400 invalid_request_error. claude-3.5/3.7 cap at 8K; opus-4.0/4.1 at
   * 32K; opus-4.5 and later at 128K; sonnet-4/haiku-4.5/mythos at 64K. Unknown models
   * fall back to a safe 8192.
   */
  private getClaudeMaxOutput(modelId: string): number {
    const id = modelId.toLowerCase();
    let cap: number;
    if (id.startsWith("claude-3-5-") || id.startsWith("claude-3-7-") || id.startsWith("claude-3-haiku")) cap = 8192;
    // Opus 4.0 / 4.1 cap at 32K; Opus 4.5 and later (4.5/4.6/4.7/4.8) cap at 128K.
    else if (id.startsWith("claude-opus-4-0") || id.startsWith("claude-opus-4-1")) cap = 32000;
    // The Claude 5 families (Opus 5 / 5.5, Sonnet 5 / 5.5, Fable 5 / 5.1,
    // Mythos 5 / 5.1) all allow 128K (Claude API model reference). They had no
    // entry, so every one fell to the 8192 default below — 16x under.
    else if (/^claude-(?:opus|sonnet|fable|mythos)-5|^claude-haiku-5-5/.test(id)) cap = 128000;
    else if (id.startsWith("claude-opus-4-")) cap = 128000;
    else if (id.startsWith("claude-sonnet-4-") || id.startsWith("claude-haiku-4-5") || id.startsWith("claude-mythos")) cap = 64000;
    else cap = 8192;
    // Held to the app's shared ceiling, as getDeepseekMaxOutput is. Every
    // caller of this streams, which the Anthropic SDK requires for a cap this size.
    return Math.min(cap, MAX_OUTPUT_TOKENS);
  }

  /**
   * Per-model minimum prompt size for prompt caching to engage. Below this
   * threshold, Anthropic SILENTLY skips caching: the request still succeeds,
   * `cache_creation_input_tokens` is 0, and you pay full input price every
   * turn. Returns size in CHARS (≈4 chars/token) so we can cheaply check
   * `text.length` without a tokenizer round-trip.
   *
   *   Claude 5 families (not Sonnet 5) → 512 tokens
   *   Opus 4.8 / Sonnet 4.6     → 1,024 tokens
   *   Opus 4.7                  → 2,048 tokens
   *   Opus 4.6 / 4.5            → 4,096 tokens
   *   Sonnet 4.5 / 4 + Opus 4.1 / 4.0 → 1,024 tokens
   *   Haiku 4.5                 → 4,096 tokens
   *   Haiku 3.5                 → 2,048 tokens
   *
   * Source: https://platform.claude.com/docs/en/build-with-claude/prompt-caching
   */
  private getClaudeCacheMinChars(modelId: string): number {
    const id = modelId.toLowerCase();
    // Opus 4.0 / 4.1 predate the 4.5 cache-min bump and stay at 1,024 tokens
    // (they fall through to the generic claude- branch below). Every Opus 4.5
    // and later — 4.5/4.6/4.7/4.8 — needs 4,096 tokens; match on the family
    // prefix so new point releases don't silently regress to the wrong floor.
    // Anchor the 4.0/4.1 carve-out on a terminal version digit (followed by a
    // hyphen or end-of-string) so a future "claude-opus-4-10" isn't captured by
    // the "claude-opus-4-1" prefix.
    // Per the prompt-caching docs' minimum table (read 2026-12-11): 512 tokens on
    // Opus 5 / 5.5, Sonnet 5.5, Haiku 5.5, Fable and Mythos 5.x; 1,024 on Opus
    // 4.8, Sonnet 5 and Sonnet 4.6; 2,048 on Opus 4.7.
    if (/^claude-(?:opus-5|sonnet-5-5|haiku-5|fable-|mythos-5)/.test(id)) return 512 * 4;
    if (/^claude-opus-4-[01](-|$)/.test(id)) return 1024 * 4;
    if (/^claude-opus-4-8(-|$)/.test(id)) return 1024 * 4;
    if (/^claude-opus-4-7(-|$)/.test(id)) return 2048 * 4;
    if (id.startsWith("claude-opus-4-") || id.startsWith("claude-haiku-4-5")) return 4096 * 4;
    if (id.startsWith("claude-sonnet-4-6")) return 1024 * 4;
    if (id.startsWith("claude-3-5-haiku") || id.startsWith("claude-haiku-3-5")) return 2048 * 4;
    if (id.startsWith("claude-")) return 1024 * 4;
    return 4096 * 4; // unknown model → conservative
  }

  // MIRRORS isKnownGroqModel() in ipcHandlers.ts and the auto-default check in
  // CredentialsManager.setNativelyApiKey(). All three must agree about what a
  // Groq id looks like, or the picker offers a model routing rejects.
  //
  // `openai/gpt-oss-*` is Groq-hosted, NOT the OpenAI API — it is gated by the
  // Groq key. This check must therefore run before any OpenAI classification.
  private isGroqModel(modelId: string): boolean {
    // Delegates to the ONE shared predicate (groqModels.ts) — the three
    // hand-synced copies had already drifted (code-review 2026-08-23).
    const { isGroqModelId } = require('./llm/groqModels') as typeof import('./llm/groqModels');
    // OpenCode resells vendor ids behind its prefix; never let this claim one.
    return !this.isOpencodeModel(modelId) && isGroqModelId(modelId);
  }

  private isGeminiModel(modelId: string): boolean {
    if (this.isOpencodeModel(modelId)) return false;
    return modelId.startsWith("gemini-") || modelId.startsWith("models/");
  }

  private isCodexCliModel(modelId: string): boolean {
    return modelId === "codex-cli" || modelId.startsWith("codex-cli:");
  }

  private isAntigravityModel(model: string): boolean { return model.startsWith('antigravity:'); }

  private getAntigravityModelId(model: string): string { return model.replace(/^antigravity:/, ''); }

  private async *streamWithAntigravity(userPrompt: string, systemPrompt?: string, imagePaths?: string[], signal?: AbortSignal, model = this.currentModelId, direct = false, maxOutputTokens?: number): AsyncGenerator<string> {
    if (this.isLocalOnlyMode) throw new Error('Cloud providers disabled in local-only mode');
    // Direct Assist has already classified/stripped optional context. Its typed
    // current question must not be reclassified as meeting transcript here.
    this.assertOutboundScopes('antigravity', direct ? '' : userPrompt, imagePaths, direct ? this.inferEmbeddedMessageScopes(userPrompt) : []);
    const images = [];
    for (const imagePath of imagePaths || []) {
      signal?.throwIfAborted();
      images.push(await this.processImage(imagePath));
    }
    yield* AntigravityService.getInstance().stream({
      model: this.getAntigravityModelId(model), userPrompt, systemPrompt, images, signal,
      // A caller that knows the model's real budget (the notes chain) passes
      // it; the general table gives every cloud model 4,000.
      maxOutputTokens: maxOutputTokens ?? getModelCapabilities(this.getAntigravityModelId(model), false).outputBudgetTokens,
    });
  }

  /**
   * The Antigravity model a FALLBACK rung should ask for, or null when the rung
   * must not be seated.
   *
   * Two things make this necessary. streamWithAntigravity defaults `model` to
   * `currentModelId` and only strips an `antigravity:` prefix — so when
   * Antigravity is recruited as a fallback for some OTHER provider,
   * `currentModelId` is that provider's id ("gemini-3.8-flash") and would go
   * onto Antigravity's wire verbatim. And the catalogue is per-account: there is
   * no id that is safe to hardcode.
   *
   * So: the user's own Antigravity selection wins; otherwise the first model
   * discovery actually returned. If discovery has not run this session there is
   * nothing to name, and returning null skips the rung — a chain that fails at
   * the wire is worse than one rung shorter, because the rung still burns its
   * TTFT budget before the next provider gets a turn.
   */
  private antigravityFallbackModel(): string | null {
    if (this.isLocalOnlyMode) return null;
    if (this.isProviderDisabled('antigravity')) return null;
    try {
      const service = AntigravityService.getInstance();
      const signedIn = service.getStatus().signedIn;
      const cached = service.getCachedModels();
      // The provider card's model list: an un-ticked model is never used as a
      // backup (empty list = all, as everywhere else). Entries are stored as
      // `antigravity:<id>`; a bare id is accepted too.
      let allowed: string[] = [];
      try {
        const { CredentialsManager } = require('./services/CredentialsManager');
        allowed = CredentialsManager.getInstance().getCloudEnabledModels?.('antigravity') || [];
      } catch { /* no credential store: no list */ }
      // Discovery runs when Settings or the model picker asks for the catalogue,
      // or when the Active Model is an Antigravity one. With another Active
      // Model (a local one, say) nothing asked, so the rung stayed unseated for
      // the whole session. Start it in the background; this turn goes without,
      // the next one has it. At most once a minute, so a failing discovery is
      // not retried on every turn.
      if (signedIn && !cached) this.warmAntigravityCatalog(service);
      return LLMHelper.resolveAntigravityFallbackModel(signedIn, this.currentModelId, cached, allowed);
    } catch {
      // A credential-store or service failure must not take the turn down; it
      // just means no Antigravity rung this time.
      return null;
    }
  }

  private _antigravityWarmAt?: number;
  /** Notes rung name → when it last failed (generateMeetingSummary). */
  private notesRungFailedAt?: Map<string, number>;
  private notesFailures(): Map<string, number> { return (this.notesRungFailedAt ??= new Map()); }
  private warmAntigravityCatalog(service: { getModels(force?: boolean): Promise<unknown> }): void {
    const now = Date.now();
    if (now - (this._antigravityWarmAt ?? 0) < 60_000) return;
    this._antigravityWarmAt = now;
    service.getModels().catch((e: any) => {
      console.warn('[LLMHelper] Antigravity catalogue warm-up failed:', e?.message || e);
    });
  }

  /**
   * The decision half of antigravityFallbackModel, split out as a pure static so
   * it is testable: the wrapper's only other job is reaching a singleton that
   * esbuild inlines per bundle and no test can substitute.
   */
  static resolveAntigravityFallbackModel(
    signedIn: boolean, currentModelId: string, cached: readonly { id: string }[] | null,
    allowed: readonly string[] = [],
  ): string | null {
    if (!signedIn) return null;
    // The user's own selection wins over anything discovery happens to list first.
    if (currentModelId.startsWith('antigravity:')) {
      const id = currentModelId.slice('antigravity:'.length).trim();
      return id || null;
    }
    // The first model the provider card's list allows (empty list = all).
    const ok = (id: string) => allowed.length === 0 || allowed.includes(`antigravity:${id}`) || allowed.includes(id);
    const first = cached?.map((m) => m.id?.trim()).find((id) => !!id && ok(id));
    return first || null;
  }

  /**
   * Natively is the model the user picked. NOT just `currentModelId ===
   * 'natively'`: switching to Ollama or a custom / cURL endpoint leaves
   * currentModelId as it was (setModel), so a user who moved from Natively to
   * a local endpoint still has 'natively' there. Same precedence as
   * getDirectAssistSelection.
   */
  private nativelyIsActiveModel(): boolean {
    return !this.ownEndpointSelected() && this.currentModelId === 'natively';
  }

  /**
   * The user picked Ollama or a custom / cURL endpoint. currentModelId is then
   * stale (setModel leaves it alone), so it does not name the Active Model.
   */
  private ownEndpointSelected(): boolean {
    return !!(this.useOllama || this.customProvider || this.activeCurlProvider);
  }

  /**
   * currentModelId when it names the Active Model, '' behind an Ollama /
   * custom / cURL pick (where it is stale). For "the selected model if it is
   * this vendor's, else the vendor default" choices made by fallback rungs.
   */
  private cloudSelectionId(): string {
    return this.ownEndpointSelected() ? '' : (this.currentModelId || '');
  }

  private isCodexAvailable(): boolean {
    // The store spells this family 'codex-cli'; isProviderFamilyDisabled also
    // accepts the router's 'codex'.
    if (this.isProviderDisabled('codex-cli')) return false;
    // `?.`: buildTextSpareRungs asks on every selected-provider turn, so a
    // missing config (a bare instance) must read as "no Codex", not throw.
    if (!this.codexCliConfig?.enabled) return false;
    try {
      // Natively's own ChatGPT sign-in OR the Codex CLI's `codex login`.
      return getCodexAuthStatus().signedIn;
    } catch {
      return false;
    }
  }

  /**
   * The sign-in message when the user has explicitly selected a Codex model
   * that cannot run because there is no usable ChatGPT sign-in; null otherwise
   * (including when the user switched Codex off — that is not an auth problem).
   *
   * Manual chat fails with this instead of answering from another provider
   * while the model chip still says Codex (issue #558). The auto-answer path
   * keeps its fallback — a mid-meeting error has nobody to read it.
   */
  public getCodexSelectionAuthError(): string | null {
    if (!this.isCodexCliModel(this.currentModelId)) return null;
    if (this.isProviderDisabled('codex-cli') || !this.codexCliConfig.enabled) return null;
    try {
      const status = getCodexAuthStatus();
      return status.signedIn ? null : codexSignedOutMessage(status);
    } catch {
      return null;
    }
  }
  // ---------------------------

  private currentModelId: string = GEMINI_FLASH_MODEL;

  // Tripped when local Groq returns 401 (invalid key). Prevents re-trying every chat
  // turn for the rest of the session — saves ~200-500ms per turn. Reset on key update
  // via setGroqApiKey().
  private _groqLocalDisabled: boolean = false;

  public setModel(modelId: string, customProviders: (CustomProvider | CurlProvider)[] = []) {
    // Map UI short codes to internal Model IDs
    let targetModelId = modelId;
    if (modelId === 'gemini') targetModelId = GEMINI_FLASH_MODEL;
    if (modelId === 'gemini-pro') targetModelId = GEMINI_PRO_MODEL;
    if (modelId === 'claude') targetModelId = CLAUDE_MODEL;
    if (modelId === 'llama') targetModelId = GROQ_MODEL;
    if (modelId === 'deepseek') targetModelId = DEEPSEEK_MODEL;

    // Preserve the user's full custom-providers list across model selections so
    // the fallback chain can still reach a configured OpenRouter/etc. as a
    // last-resort when every cloud key is exhausted, even if the user has
    // Gemini or another cloud model currently selected. Only Ollama explicitly
    // drops the list (it's a separate runtime) — a custom + cloud switch keeps
    // the custom list intact for the next fallback.
    this.configuredCustomProviders = (customProviders as CustomProvider[]) || [];

    if (targetModelId.startsWith('ollama-')) {
      const nextOllamaModel = targetModelId.replace('ollama-', '');
      // Switching between two Ollama models: unload the OLD one if it was pinned so
      // we don't hold two models resident; the new one re-pins on its next prewarm.
      if (this.useOllama && this.ollamaModel && this.ollamaModel !== nextOllamaModel) {
        this.releaseOllamaPin(this.ollamaModel);
      }
      // A DIFFERENT Ollama model was picked: forget which installed model reads
      // images, so it is worked out again for the new selection (the resolver
      // prefers the selected model when that one reads images). Without this,
      // picking a vision model after a text model left the previously resolved
      // model answering every screenshot — in the screenshot chain, and since
      // 2026-10-01 in "Keep screenshots on this device" and the screen record
      // too. Re-selecting the same model keeps what was learned.
      if (!this.useOllama || this.ollamaModel !== nextOllamaModel) {
        this.ollamaVisionModel = null;
        this.ollamaVisionNegativeUntil = 0;
      }
      this.useOllama = true;
      this.ollamaModel = nextOllamaModel;
      this.customProvider = null;
      this.activeCurlProvider = null;
      console.log(`[LLMHelper] Switched to Ollama: ${this.ollamaModel}`);
      return;
    }

    const custom = customProviders.find(p => p.id === targetModelId);
    if (custom) {
      if (this.useOllama) this.releaseOllamaPin(this.ollamaModel);
      this.useOllama = false;
      this.customProvider = custom;
      this.activeCurlProvider = null;
      console.log(`[LLMHelper] Switched to Custom Provider: ${custom.name}`);
      return;
    }

    // Standard Cloud Models
    if (this.useOllama) this.releaseOllamaPin(this.ollamaModel);
    this.useOllama = false;
    // Keep `this.customProvider = null` — only the ACTIVE selection belongs
    // there. The full list of configured custom providers is preserved in
    // `this.configuredCustomProviders` above and consulted independently by
    // the fallback chain in _streamChatInner.
    this.customProvider = null;
    this.activeCurlProvider = null;
    this.currentModelId = targetModelId;

    // Update specific model props if needed
    if (targetModelId === GEMINI_PRO_MODEL) this.geminiModel = GEMINI_PRO_MODEL;
    if (targetModelId === GEMINI_FLASH_MODEL) this.geminiModel = GEMINI_FLASH_MODEL;

    console.log(`[LLMHelper] Switched to Model: ${targetModelId}`);
    // Keep OpenRouter's "which models read images" answers current (2026-10-01).
    if (this.isOpenRouterModel(targetModelId)) void this.refreshOpenRouterVisionData();
    // …and, when nothing says whether this model reads images, test it once.
    this.maybeProbeSelectedVision();
  }

  /**
   * Spare rungs for a text turn whose SELECTED provider is a single terminal
   * branch (Custom / cURL / LiteLLM / NVIDIA NIM).
   *
   * Those branches return unconditionally, so until now a user on their own
   * gateway had no failover at all on the text path — and, worse, the only
   * mechanism in this file that converts SLOWNESS into failover is the Natively
   * TTFT race, which they never reach. A provider that connects and then goes
   * quiet throws nothing, so no catch fires and nothing falls through; the outer
   * live deadline was the only thing that noticed, and a deadline can only give
   * up.
   *
   * Deliberately does NOT include a configured-but-not-active custom provider,
   * even though installConfiguredCustomForRace exists for the Natively race.
   * That helper temporarily reassigns `this.customProvider`, and while it is
   * swapped answerLatencyKey() resolves to the WRONG provider — a first token
   * arriving in that window would file the latency sample under a gateway the
   * user has not selected and poison its adaptive budget. Adding it needs the
   * key pinned for the turn first; the rungs below touch no instance state.
   */
  /**
   * Did THIS route actually go through the shared fallback engine?
   *
   * IntelligenceEngine suppresses its verbatim regeneration when the engine has
   * already retried, and it used to ask `isUsingUserEndpoint()`. That predicate
   * is about WHOSE ENDPOINT is being billed, not about whether a retry happened,
   * and the two disagree for exactly one route: the cURL provider. Branch 2b
   * calls executeCustomProvider, which returns Promise<string> — it is fully
   * blocking, has no first token to race, and is deliberately NOT wrapped in
   * the engine. A cURL user therefore got no engine retry AND no regeneration:
   * measured, one request and then the canned line. Strictly worse than before
   * the failover work, which at least still regenerated.
   *
   * Wrapping 2b instead would be the wrong tool — a hedge on a blocking call
   * duplicates the whole request for no latency win.
   */
  public hasEngineLevelRetry(): boolean {
    // A Background Model answer is not wrapped in the engine (the fast block
    // runs before every rung), so a stalled one needs the caller's regeneration.
    if (this.fastPickForTextTurn()) return false;
    if (this.useOllama || this.isUsingCodexCli()) return false;
    if (this.activeCurlProvider) return false;      // branch 2b: blocking, terminal
    return this.activeModelIsUserEndpoint();
  }

  private buildTextSpareRungs(
    userContent: string,
    finalSystemPrompt: string,
    thinkingBudget: number,
    excludeIds: string[] = [],
  ): TextStreamProvider[] {
    const spares: TextStreamProvider[] = [];
    // Belt and braces with the per-method guards: a local-only user gets no
    // cloud spare offered at all, so the failure mode is "no spare" rather
    // than "a spare that throws on every turn".
    if (this.isLocalOnlyMode) return spares;
    // …and none for a turn carrying text from a kept-on-device screenshot:
    // every spare is a cloud provider, and the boundary would refuse each one.
    if (hasOnDeviceScreenText(userContent)) return spares;
    const skip = new Set(excludeIds);
    let prio = 1;
    // The user's OWN providers come first and Natively comes LAST (2026-12-09).
    // Every caller of this list is a turn on a provider the user chose
    // (streamSelectedProviderWithFailover), and Natively used to be the first
    // spare, so a slow own model (a local Qwen in WSL, measured on a customer's
    // Windows PC) failed over to Natively on nearly every answer and spent the
    // plan's AI usage the user had set up their own providers to avoid.
    //
    // Order matters more than it looks: the budget left after the primary's
    // failover point is about 3.2 s against MIN_USEFUL_RUNG_MS of 3 s, and a
    // spare without its own ttftTimeoutMs takes all of what is left, so in
    // practice only the FIRST spare here ever runs. Fastest first-token first:
    // Gemini Flash, Groq, then the two sign-in providers (Antigravity, then
    // Codex, whose first token is 1.7–2.0 s), and Natively only when none of
    // them is set up. Switching Natively off in Settings removes it entirely.
    if (!skip.has('gemini_flash') && this.client) {
      spares.push({
        id: 'gemini_flash', name: 'Gemini Flash', isLocal: false, priority: prio++,
        open: (sig) => this.streamWithGeminiModel(userContent, GEMINI_FLASH_MODEL, undefined, finalSystemPrompt, sig, thinkingBudget),
      });
    }
    if (!skip.has('groq') && this.groqClient) {
      // The caller's prompt, like the two rungs above (2026-09-29). This rung
      // used to send the legacy GROQ_SYSTEM_PROMPT — a job-interview persona
      // ("Yeah, so I've used that in a few projects…") — whatever the mode,
      // discarding the turn's V3/v2 prompt, so a failover changed who was
      // speaking and invited invented experience. finalSystemPrompt already
      // carries the language instruction.
      const groqSystem = finalSystemPrompt;
      spares.push({
        id: 'groq', name: 'Groq', isLocal: false, priority: prio++,
        open: (sig) => this.streamWithGroq(userContent, GROQ_MODEL, groqSystem, sig),
      });
    }
    // Antigravity: the model is the user's Antigravity pick or, when the Active
    // Model is another provider, the first model of the discovered catalogue,
    // which parseAntigravityModels sorts Flash-first. Null (not signed in,
    // switched off, or no catalogue yet) seats no rung.
    const antigravityModel = skip.has('antigravity') ? null : this.antigravityFallbackModel();
    if (antigravityModel) {
      spares.push({
        id: 'antigravity', name: `Antigravity (${antigravityModel})`, isLocal: false, priority: prio++,
        open: (sig) => this.streamWithAntigravity(userContent, finalSystemPrompt, undefined, sig, `antigravity:${antigravityModel}`),
      });
    }
    if (!skip.has('codex') && this.isCodexAvailable()) {
      spares.push({
        id: 'codex', name: 'Codex', isLocal: false, priority: prio++,
        // Low reasoning effort, as the screenshot path asks: a spare has about
        // 3 s to reach its first token, and the user's own effort setting
        // (often medium or high, sized for typed coding questions) misses it.
        open: (sig) => this.streamWithCodexCli(userContent, finalSystemPrompt, true, undefined, sig, undefined, { modelReasoningEffort: 'low' }),
      });
    }
    if (!skip.has('natively') && this.hasNatively()) {
      spares.push({
        id: 'natively', name: 'Natively API', isLocal: false, priority: prio++,
        ttftTimeoutMs: NATIVELY_TEXT_TTFT_MS,
        open: (sig) => this.streamWithNatively(userContent, finalSystemPrompt, undefined, sig, INTERACTIVE_CONNECT_TIMEOUT_MS),
      });
    }
    return spares;
  }

  /**
   * When to launch the parallel retry, for a single-provider user who has no
   * spare rung to fail over to.
   *
   * MUST sit ABOVE this endpoint's observed first token, or the hedge fires on
   * turns that were about to succeed and bills the user's own key twice for
   * nothing. The engine's own default (hedgeDelayDefaultMs, clamped 2.5-6s) is
   * sized for the shipped text chain and is far too eager for a gateway
   * measured at 11.6s — and its EWMA input is absent here anyway, because the
   * selected provider's terminal branch never populated textHealth. So the
   * delay comes from the same decaying max the adaptive ceiling uses; a second
   * latency statistic for one provider is the recurring mistake in this area.
   */
  // Lazily materialised, like textHealth: suites drive this class on
  // Object.create(LLMHelper.prototype) instances that never run initialisers.
  private _turnCallBudget?: TurnCallBudget;
  private _providerBreaker?: ProviderCircuitBreaker;
  private callBudget(): TurnCallBudget {
    if (!this._turnCallBudget) this._turnCallBudget = new TurnCallBudget();
    return this._turnCallBudget;
  }
  private providerBreakerFor(): ProviderCircuitBreaker {
    if (!this._providerBreaker) this._providerBreaker = new ProviderCircuitBreaker();
    return this._providerBreaker;
  }

  private hedgeDelayForBudget(budgetMs: number): number {
    // The Active Model's own measurement: this runs inside its rung, which is
    // reached only when no Background Model answered the turn.
    const observed = this.observedLatencyFor(this.activeAnswerLatencyKey());
    const floor = Math.round(budgetMs * 0.5);
    const ceil = Math.round(budgetMs * 0.85);
    if (!observed || observed.count <= 0) return Math.round(budgetMs * 0.6);
    return Math.min(ceil, Math.max(floor, Math.round(observed.maxMs) + 1500));
  }

  /**
   * Run a single-terminal-rung text turn through the shared fallback engine, so
   * that a STALL fails over (or, with nothing to fail over to, is retried in
   * parallel) instead of running out the clock.
   *
   * The rung budget comes from the live route table, NOT
   * DEFAULT_TEXT_FALLBACK_CONFIG's 2_500ms. That default is sized for the
   * shipped chain; applying it here would fail this population over at 2.5s
   * when their measured tail is 11.6s, silently undoing the whole route table.
   */
  private async *streamSelectedProviderWithFailover(opts: {
    id: string;
    name: string;
    open: (signal: AbortSignal) => AsyncGenerator<string, void, unknown>;
    userContent: string;
    finalSystemPrompt: string;
    thinkingBudget: number;
    abortSignal?: AbortSignal;
    /** This turn carries a screenshot — see the guard at the top of the body. */
    hasImages?: boolean;
    /** Rungs this provider must never fail over to (itself, above all). */
    excludeSpareIds?: string[];
  }): AsyncGenerator<string, void, unknown> {
    // An image-bearing turn gets NO spares and NO hedge. Every spare rung built
    // below is text-only, so failing over would silently drop the screenshot and
    // answer a different question than the user asked. Image turns are supposed
    // to be intercepted by the unified vision chain far above this; reaching here
    // with images means that chain already declined, and a text-only rescue is
    // not a rescue.
    if (opts.hasImages) {
      yield* opts.open(opts.abortSignal ?? new AbortController().signal);
      return;
    }
    // Dynamic, like every other liveDeadlines use in this file — a static
    // import here closes a module cycle.
    const { totalHardTimeoutMs, loneProviderHedgeDelayMs } = await import('./llm/liveDeadlines');
    // The Active Model's rung, so its own endpoint class and measurement — the
    // public predicates follow a Background Model pick, which did not answer.
    const budgetMs = totalHardTimeoutMs({
      isUserEndpoint: this.activeModelIsUserEndpoint(),
      observedUserEndpointLatency: this.observedLatencyFor(this.activeAnswerLatencyKey()),
    });
    const spares = this.buildTextSpareRungs(opts.userContent, opts.finalSystemPrompt, opts.thinkingBudget, [opts.id, ...(opts.excludeSpareIds ?? [])]);

    // How long to wait on this provider before doing something else. With a
    // spare behind it that is a FAILOVER trigger; with nothing behind it, it is
    // the whole budget, because giving up early on the only provider you have
    // buys nothing. Same question either way, so the same number answers it —
    // and it is measurement-aware, which is what stops a gateway with a known
    // 11.6s tail being abandoned at the engine's text-sized 2.5s default.
    let primaryTtftMs = spares.length > 0 ? this.hedgeDelayForBudget(budgetMs) : budgetMs;

    // Fit the spare rungs INSIDE the caller's ceiling. Each rung previously
    // declared its own ttft (natively 8000) or inherited the whole budget, so
    // the chain's worst case was primary + 8000 + budget + budget against a
    // budget-sized ceiling: measured on a 15000ms route, rung 3 opened at
    // 13047ms with 1953ms left and rung 4 never opened at all. Opening a rung
    // that cannot reach first token before the caller kills the turn is not a
    // failover, it is a billed request with no chance of winning. So walk the
    // spares against the remaining time and drop the ones that do not fit.
    let remainingForSpares = Math.max(0, budgetMs - primaryTtftMs);
    const fittedSpares: TextStreamProvider[] = [];
    // Only the first spare that fits usually runs, so a dead one there (a key
    // out of quota) would lose every slow-primary turn (2026-12-09, now that
    // Natively is the LAST spare). A spare whose breaker is open is skipped;
    // one that failed in the last 5 minutes with no success since goes behind
    // the healthy ones, so at most one turn is lost to it.
    const fitBreaker = this.providerBreakerFor();
    const usable = spares.filter((sp) => !fitBreaker.isOpen(sp.id));
    const recentlyFailed = (sp: TextStreamProvider) => fitBreaker.failedWithin(sp.id, SPARE_FAILURE_DEMOTE_MS);
    const fitOrder = [...usable.filter((sp) => !recentlyFailed(sp)), ...usable.filter(recentlyFailed)];
    for (const spare of fitOrder) {
      if (remainingForSpares < MIN_USEFUL_RUNG_MS) break;
      const want = spare.ttftTimeoutMs ?? remainingForSpares;
      const give = Math.min(want, remainingForSpares);
      fittedSpares.push({ ...spare, ttftTimeoutMs: give });
      remainingForSpares -= give;
    }
    // If fitting dropped EVERY spare, this is the lone-provider case after all,
    // and both decisions above were made on the pre-fitting count: the primary
    // would keep a shortened failover-trigger ttft while having nothing to fail
    // over to, and no hedge would be armed — strictly worse than before rung
    // fitting existed. Today the arithmetic cannot quite reach that (the
    // user-endpoint budget is observed+5000 while the hedge fires at
    // observed+1500, leaving exactly 3500ms, and the shipped 8000ms route never
    // records latency so it always leaves 3200ms) — but that is a coincidence
    // of two unrelated constants, not a guarantee, and it would break silently
    // the day either one moves. Decide from what actually survived.
    if (fittedSpares.length === 0) primaryTtftMs = budgetMs;
    // Per-turn call budget + per-family breaker (forensics 2026-11-13, F-LAT-10;
    // ADR-003). Keyed on the turn's own abort signal: speculation, prefetch and
    // the answer each carry one, and a regeneration shares its turn's (replayed
    // with the same signal, or aliased in retryAnswerCall). Every call below is
    // charged to it and gets no SDK-internal retries.
    const turnKey: object = opts.abortSignal ?? {};
    const budget = this.callBudget();
    const breaker = this.providerBreakerFor();
    const guard = (family: string, name: string, open: (sig: AbortSignal) => AsyncGenerator<string, void, unknown>) =>
      guardProviderOpen({ family, name, turnKey, budget, breaker, outerSignal: opts.abortSignal, open });
    for (let i = 0; i < fittedSpares.length; i++) {
      const spare = fittedSpares[i];
      const spareOpen = spare.open;
      fittedSpares[i] = { ...spare, open: (sig, attempt) => guard(spare.id, spare.name, (s) => spareOpen(s, attempt))(sig) };
    }
    // A hedge is the turn's second call; with fewer than two left it would only
    // be refused, so it is not armed at all.
    const hedging = fittedSpares.length === 0 && budget.remaining(turnKey) >= 2;
    const primary: TextStreamProvider = {
      id: opts.id, name: opts.name, isLocal: false, priority: 0,
      ttftTimeoutMs: primaryTtftMs,
      open: guard(opts.id, opts.name, (sig) => opts.open(sig)),
    };
    if (hedging) {
      // A distinct id so the primary's own breaker does not suppress its hedge.
      // The cost of the distinct id is that the hedge gets its own cooldown, so
      // a chronically dead provider keeps being hedged — accepted, because the
      // alternative is that the first failure disables the only retry this user
      // has.
      primary.hedgeWith = {
        id: `${opts.id}#hedge`,
        name: `${opts.name} (parallel retry)`,
        open: guard(opts.id, `${opts.name} (parallel retry)`, (sig) => opts.open(sig)),
      };
    }

    console.log('[LLMHelper] selected-provider text turn', {
      provider: opts.id, budgetMs, primaryTtftMs,
      spares: fittedSpares.map(p => `${p.id}@${p.ttftTimeoutMs}ms`),
      sparesDropped: spares.length - fittedSpares.length,
      mode: hedging ? 'hedged (no spare rung configured)' : 'failover',
    });

    // Lazily materialised: several suites drive _streamChatInner on an
    // Object.create(LLMHelper.prototype) instance, which never runs the field
    // initialisers, so this map is undefined there. The engine dereferences it
    // unconditionally, so without this the whole turn throws rather than merely
    // losing its health tracking.
    if (!this.textHealth) this.textHealth = new Map();
    // Post-commit failures must REACH this method. The shared engine's default
    // is to end the stream silently when the committed provider dies, which
    // read as a complete answer: forensics 2026-11-13 (F-ACC-01) replayed
    // "Raw spans are kept for 14" and "…When a node joins or" shown and stored
    // as finished answers. With rethrowAfterCommit the engine still never
    // switches providers mid-answer; it only tells us, and the turn ends with
    // the truncation marker that _streamChatTracked turns into the outcome.
    const loneHedgeMs = loneProviderHedgeDelayMs(budgetMs, this.observedLatencyFor(this.activeAnswerLatencyKey()));
    const commit = { emitted: false };
    try {
      yield* this.trackCommit(runStreamingTextFallback(
        [primary, ...fittedSpares],
        this.textHealth,
        {
          ...DEFAULT_TEXT_FALLBACK_CONFIG,
          // One attempt per rung: the hedge is already a second concurrent call,
          // and maxAttempts 2 would make a single-provider turn four billed
          // requests before the chain even ends.
          maxAttempts: 1,
          ttftTimeoutMs: budgetMs,
          hedgeEnabled: hedging,
          // The lone provider's only failover, so it fires at a first-useful
          // point (F-LAT-03): 4 s unmeasured instead of 9 s, and just above the
          // endpoint's own slowest first token once measured. The same number is
          // the floor, so the engine's EWMA (~p50) can only push it later.
          hedgeDelayDefaultMs: loneHedgeMs,
          hedgeDelayMinMs: loneHedgeMs,
          hedgeDelayMaxMs: Math.max(loneHedgeMs, Math.round(budgetMs * 0.9)),
          rethrowAfterCommit: true,
        },
        {},
        opts.abortSignal,
      ), commit);
    } catch (e: any) {
      if (commit.emitted) {
        // A cancel is not a truncation: end quietly, as before.
        if (opts.abortSignal?.aborted) return;
        console.warn(`[LLMHelper] ${opts.name} failed AFTER first token — ending stream as incomplete: ${e?.message || e}`);
        yield LLMHelper.TRUNCATION_SENTINEL;
        return;
      }
      throw e;
    }
  }

  /**
   * Pick a configured-but-not-selected custom provider as a last-resort fallback
   * for the live cascade. Returns the first one (arbitrary — users typically
   * configure at most one or two). Returns null if none configured.
   */
  private pickConfiguredCustomProviderForFallback(): CustomProvider | null {
    if (!this.configuredCustomProviders.length) return null;
    // Skip the actively-selected one (already on the early-return path) and
    // skip any whose key/url is empty (defensive — partial saves can leave
    // an entry behind with no real config).
    for (const cp of this.configuredCustomProviders) {
      if (cp.id === this.customProvider?.id) continue;
      if (!cp.curlCommand) continue;
      return cp;
    }
    return null;
  }

  /**
   * Add a configured custom provider as a rung in the Natively TTFT race.
   * Returns a restore thunk (or null if no configured custom was found) — the
   * caller MUST invoke it after the race so `this.customProvider` reflects the
   * user's actual selection, not the temporary fallback install.
   *
   * `textProviders` is mutated in place to add the rung. `finalSystemPrompt`
   * is passed through to streamWithCustom as-is.
   */
  private installConfiguredCustomForRace(
    textProviders: TextStreamProvider[],
    message: string,
    context: string | undefined,
    finalSystemPrompt: string,
    isMultimodal: boolean,
    imagePaths?: string[],
  ): (() => void) | null {
    const configuredCustomForRace = this.pickConfiguredCustomProviderForFallback();
    if (!configuredCustomForRace) return null;
    // Local-only guard — mirror of the rung #6 gate in _streamChatInner. A
    // local-only user (Ollama/Whisper) must NEVER have a saved cloud custom
    // provider appear in the race. streamWithCustom has no internal guard,
    // so we add the rung conditionally here.
    if (this.isLocalOnlyMode) return null;
    if (isMultimodal && imagePaths) return null; // vision path handles images
    const prevCustom = this.customProvider;
    this.customProvider = configuredCustomForRace;
    let prio = textProviders.length;
    textProviders.push({
      id: 'custom', name: `Custom (${configuredCustomForRace.name})`, isLocal: false, priority: prio++,
      open: (sig) => this.streamWithCustom(message, context, undefined, finalSystemPrompt, sig),
    });
    return () => { this.customProvider = prevCustom; };
  }

  private buildCodexCliPrompt(userContent: string, systemPrompt?: string): string {
    return [systemPrompt, userContent].filter(Boolean).join('\n\n');
  }

  // Fast Response Mode has no Codex setting of its own any more (2026-09-26).
  // The Background Model is where the user picks what that mode answers with —
  // including a Codex model other than the Codex default, which is what the
  // Codex card's old "Fast Mode Model" was for (codexModelForFastPick). Auto's
  // Codex candidate and the fallback ladder's Codex rung run the Codex default,
  // so the `fastMode` flag the callers still pass no longer changes the model.
  private getSelectedCodexCliModel(): string {
    if (this.currentModelId.startsWith("codex-cli:")) {
      // A selection persisted from an earlier build's presets (gpt-5.4,
      // gpt-5.3-codex, spark) is rejected for a ChatGPT account on every turn;
      // run the configured model instead.
      return chatGptCompatibleModel(this.currentModelId.slice("codex-cli:".length), this.codexCliConfig.model);
    }
    return this.codexCliConfig.model;
  }

  /** The Codex model a Background Model pick names: the bare `codex-cli` entry
      is the Codex default, and a ChatGPT-rejected id falls back to it as above. */
  private codexModelForFastPick(modelId: string): string {
    return modelId.startsWith("codex-cli:")
      ? chatGptCompatibleModel(modelId.slice("codex-cli:".length), this.codexCliConfig.model)
      : this.codexCliConfig.model;
  }

  private async generateWithCodexCli(userContent: string, systemPrompt?: string, fastMode = false, imagePaths?: string[], signal?: AbortSignal): Promise<string> {
    if (!this.isCodexAvailable()) throw new Error('Codex CLI transport is disabled or ChatGPT is signed out.');
    // Codex routes to chatgpt.com/backend-api — it is a CLOUD provider, and it
    // needs the same local-only last boundary every other cloud provider has.
    // The vision chain already omits it when isLocalOnlyMode is set, but that
    // is a list-BUILD exclusion; this is the boundary that holds for any path
    // reaching the transport another way. (VisionProviderRegistry marks Codex
    // isLocal:true as a routing hint meaning "no API key" — that hint must
    // never be mistaken for "stays on this device". See visionPolicy.ts.)
    if (this.isLocalOnlyMode) throw new Error("Cloud providers disabled in local-only mode");
    // Codex had NO boundary at all. It is the sharpest case: visionPolicy.ts
    // keeps it out of isLocalVisionProvider precisely because it routes to
    // chatgpt.com/backend-api, so a screenshot going out here is a cloud send
    // that both the code and the user could mistake for a local one.
    // The disabled-provider term is redundant with isCodexAvailable() above and
    // stays for uniformity; the vision + scope terms are new coverage.
    this.assertOutboundScopes('codex', userContent, imagePaths);
    const model = this.getSelectedCodexCliModel();
    // System prompt is sent separately as `body.instructions` (the
    // Responses-API field the Codex backend uses for system content),
    // NOT concatenated into the user prompt. Concatenation diverges
    // from how the codex CLI processes the same prompts — different
    // role classification, different prompt caching, different
    // instruction-following behavior. Matches open-sse CodexExecutor.
    // transformRequest (codex.md:395-487).
    return CodexCliService.run(this.codexCliConfig.path, {
      prompt: userContent,
      instructions: systemPrompt,
      model,
      timeoutMs: this.codexCliConfig.timeoutMs,
      imagePaths,
      sandboxMode: this.codexCliConfig.sandboxMode,
      serviceTier: this.codexCliConfig.serviceTier,
      modelReasoningEffort: this.codexCliConfig.modelReasoningEffort,
      signal,
    });
  }

  private async *streamWithCodexCli(userContent: string, systemPrompt?: string, fastMode = false, imagePaths?: string[], signal?: AbortSignal, modelOverride?: string, tuning?: { modelReasoningEffort?: CodexCliConfig['modelReasoningEffort']; serviceTier?: CodexCliConfig['serviceTier'] }): AsyncGenerator<string, void, unknown> {
    if (!this.isCodexAvailable()) throw new Error('Codex CLI transport is disabled or ChatGPT is signed out.');
    // Codex routes to chatgpt.com/backend-api — it is a CLOUD provider, and it
    // needs the same local-only last boundary every other cloud provider has.
    // The vision chain already omits it when isLocalOnlyMode is set, but that
    // is a list-BUILD exclusion; this is the boundary that holds for any path
    // reaching the transport another way. (VisionProviderRegistry marks Codex
    // isLocal:true as a routing hint meaning "no API key" — that hint must
    // never be mistaken for "stays on this device". See visionPolicy.ts.)
    if (this.isLocalOnlyMode) throw new Error("Cloud providers disabled in local-only mode");
    // See generateWithCodexCli. This is a generator, so the check runs on the
    // first next() rather than at call time — still strictly before any byte
    // reaches CodexCliService.stream, which is the property that matters.
    this.assertOutboundScopes('codex', userContent, imagePaths);
    const model = modelOverride || this.getSelectedCodexCliModel();
    // See note in generateWithCodexCli — system prompt is sent
    // separately as `body.instructions`, not concatenated.
    yield* CodexCliService.stream(this.codexCliConfig.path, {
      prompt: userContent,
      instructions: systemPrompt,
      model,
      timeoutMs: this.codexCliConfig.timeoutMs,
      imagePaths,
      sandboxMode: this.codexCliConfig.sandboxMode,
      serviceTier: tuning?.serviceTier ?? this.codexCliConfig.serviceTier,
      modelReasoningEffort: tuning?.modelReasoningEffort ?? this.codexCliConfig.modelReasoningEffort,
      signal,
    });
  }

  public switchToCurl(provider: CurlProvider) {
    if (this.useOllama) this.releaseOllamaPin(this.ollamaModel);
    this.useOllama = false;
    this.customProvider = null;
    this.activeCurlProvider = provider;
    console.log(`[LLMHelper] Switched to cURL provider: ${provider.name}`);
  }

  // Trim a context blob to fit within the active model's prompt budget.
  // Cloud tier always returns text unchanged. Local tiers drop oldest lines first.
  /**
   * The proxy-reported input ceiling for a model id, or null when the id is not
   * gateway-routed or the proxy never reported one.
   */
  private litellmInputCapFor(modelId: string): number | null {
    if (!modelId?.startsWith('litellm/')) return null;
    return this.litellmModelInputCaps.get(modelId.replace('litellm/', '')) ?? null;
  }

  /**
   * The same ceiling for a 9Router-routed model, read from the catalogue cache
   * that refreshNinerouterModelCatalogue fills from `/v1/models`.
   *
   * 9Router reports `context_length` per model and its own DEFAULT_CAPABILITIES
   * floor is 200k, but its catalogue is full of genuinely small models -- a
   * stock instance lists Gemma and GLM variants well under that. Without this
   * the id resolves to the full cloud tier and fitContextForCurrentModel returns
   * early for anything at or above 100k, so a small model behind the proxy gets
   * a cloud-sized prompt and either 400s or is truncated upstream where nothing
   * here can see it.
   *
   * Absent means "no extra cap", never "cap at zero".
   */
  private ninerouterInputCapFor(modelId: string): number | null {
    if (!modelId?.startsWith('ninerouter/')) return null;
    return this.ninerouterModelInputCaps.get(modelId.replace('ninerouter/', '')) ?? null;
  }

  /**
   * The context window a gateway reported for a Direct Assist selection, or
   * undefined. requestBuilder sizes the prompt to the model's window, and a
   * proxied id resolves to the full cloud tier, so without this a small model
   * behind LiteLLM or 9Router would be handed a cloud-sized prompt.
   */
  public getDirectAssistContextWindowTokens(selection: DirectAssistSelection): number | undefined {
    if (selection.provider === 'litellm') return this.litellmInputCapFor(selection.model) ?? undefined;
    if (selection.provider === 'ninerouter') return this.ninerouterInputCapFor(selection.model) ?? undefined;
    return undefined;
  }

  public fitContextForCurrentModel(text: string, reservedOutputTokens?: number): string {
    if (!text) return text;
    const modelId = this.useOllama ? this.ollamaModel : this.currentModelId;
    const caps = getModelCapabilities(modelId, this.useOllama);
    // A gateway-routed model keeps the cloud tier by design, so its declared
    // maxContextTokens is the tier's, not the upstream's. Where the proxy told
    // us the real input ceiling, that wins — it is the only authoritative
    // number available, and without it the early return below skipped trimming
    // entirely for every proxied model. Read synchronously from the cache the
    // per-request resolveLitellmMaxTokens call already populates; an empty
    // cache simply leaves the previous behaviour in place.
    const maxContextTokens = Math.min(
      caps.maxContextTokens,
      this.litellmInputCapFor(modelId) ?? Number.POSITIVE_INFINITY,
      this.ninerouterInputCapFor(modelId) ?? Number.POSITIVE_INFINITY,
      // Ollama runs at the window the request asks for (num_ctx), not the
      // model's native one; a 128k llama3.1 gets 16k.
      this.useOllama ? ollamaRequestContext(modelId) : Number.POSITIVE_INFINITY,
    );
    if (maxContextTokens >= 100_000) return text;
    const reserved = reservedOutputTokens ?? 2000;
    const cap = Math.floor(maxContextTokens * 0.8);
    const totalFor = (s: string) => caps.promptBudgetTokens + reserved + estimateTokens(s);
    if (totalFor(text) <= cap) return text;
    // Oldest lines first, as before; the design on the table is kept whole or
    // left out whole (see localContextTrim). `totalFor(s) <= cap`, solved for
    // the length of s at four characters to a token.
    return trimUserContentToFit(text, Math.max(0, Math.floor(cap - caps.promptBudgetTokens - reserved) * 4));
  }

  // Trim a transcript array to fit within the active model's prompt budget.
  public fitTranscriptForCurrentModel(turns: TranscriptTurn[]): TranscriptTurn[] {
    const modelId = this.useOllama ? this.ollamaModel : this.currentModelId;
    const caps = getModelCapabilities(modelId, this.useOllama);
    const budget = Math.max(0, Math.floor(caps.maxContextTokens * 0.8) - caps.promptBudgetTokens - caps.outputBudgetTokens);
    return truncateTranscriptToFit(turns, budget);
  }

  private cleanJsonResponse(text: string): string {
    // Remove markdown code block syntax if present
    text = text.replace(/^```(?:json)?\n/, '').replace(/\n```$/, '');
    // Remove any leading/trailing whitespace
    text = text.trim();
    return text;
  }

  private async callOllama(prompt: string, imagePath?: string | string[], systemPrompt?: string): Promise<string> {
    this.cancelOllamaRecordFor(undefined);
    try {
      let images: string[] | undefined;
      const imagePaths = Array.isArray(imagePath) ? imagePath : imagePath ? [imagePath] : [];
      if (imagePaths.length > 0) {
        const encoded: string[] = [];
        for (const path of imagePaths) {
          try {
            const imageData = await fs.promises.readFile(path);
            encoded.push(imageData.toString("base64"));
          } catch (e) {
            console.warn("[LLMHelper] callOllama: failed to read image, skipping:", path, e);
          }
        }
        if (encoded.length > 0) images = encoded;
      }
      // An image goes to the model that reads images (2026-10-01): the one the
      // local-vision check resolved, which is the selected model whenever that
      // one reads images itself. A text turn is unchanged, and so is a daemon
      // on another machine (localVisionOverride: the selected model answers).
      const ollamaModel = (images && this.localVisionOverride(imagePaths)) || this.ollamaModel;

      const sys = systemPrompt ? this.resolveLocalSystemPrompt(systemPrompt) : TINY_SYSTEM_PROMPT;
      // Per-request hard guard: trim userContent (never sys) until total fits the
      // window requested below as num_ctx (ollamaRequestContext).
      let userContent = prompt;
      const maxCtx = ollamaRequestContext(ollamaModel);
      let total = estimateTokens(sys) + estimateTokens(userContent) + 2000;
      if (total > maxCtx) {
        console.warn('[Ollama] context overflow', { model: ollamaModel, total, max: maxCtx });
        // Oldest lines first, as before — but never half of the design on the
        // table (see localContextTrim).
        userContent = trimUserContentToFit(userContent, userContentRoomChars(maxCtx, sys));
      }
      const userMessage: any = { role: 'user', content: userContent };
      if (images) userMessage.images = images;
      const messages = [
        { role: 'system', content: sys },
        userMessage,
      ];

      console.log(`[LLMHelper] Ollama call → model=${ollamaModel} sysLen=${sys.length} userLen=${userContent.length} images=${images?.length ?? 0}`);

      const ollamaBody: any = {
        model: ollamaModel,
        messages,
        stream: false,
        // Keep the model resident between turns (see ollamaKeepAlive / streamWithOllama).
        keep_alive: this.ollamaKeepAlive,
        options: {
          temperature: 0.7,
          top_p: 0.9,
          // Without it Ollama uses its 4096-token default and drops the start of
          // a longer prompt (the system prompt) silently.
          num_ctx: maxCtx,
        }
      };
      if (this.isThinkingModel(ollamaModel)) ollamaBody.think = false;
      const response = await fetch(`${this.ollamaUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(ollamaBody),
        signal: AbortSignal.timeout(120_000),
      });

      if (!response.ok) {
        const body = await response.text().catch(() => '');
        throw new Error(`Ollama API error: ${response.status} ${response.statusText} ${body.slice(0, 200)}`);
      }

      const data: any = await response.json();
      const out = data?.message?.content ?? data?.response ?? '';
      return out;
    } catch (error: any) {
      console.error("[LLMHelper] Error calling Ollama:", error?.message || error);
      throw new Error(`Failed to connect to Ollama: ${error.message}. Make sure Ollama is running on ${this.ollamaUrl}`);
    }
  }

  /**
   * PURE. Its one caller — WhatToAnswerLLM.ts:407 — uses the answer to pick a
   * context-assembly branch and then routes through `streamChat`, which does
   * its own `ensureOllamaModelSelected` before dispatching. So the model
   * repair is not needed here, and doing it would let a capability question
   * reassign the user's runtime model.
   */
  public async canUseLocalFallback(needsVision = false): Promise<boolean> {
    return this.checkOllamaAvailable(needsVision);
  }

  /**
   * Exactly the condition the provider-data-scope fallback gate uses, so the
   * Privacy panel can show what will ACTUALLY happen to a denied scope.
   *
   * Deliberately NOT `canUseLocalFallback`: that one omits the `useOllama`
   * term, but every scope-denial site gates on `this.useOllama &&
   * this.ensureOllamaModelSelected(...)` (see the `ollamaAvailable` locals in
   * `_streamChatInner` and `chatWithGemini`). "Ollama has models installed" and
   * "Ollama is the selected provider" are different questions, and only the
   * second one predicts the fallback. The UI previously answered with
   * `ollamaModels.length > 0`, which is neither.
   *
   * PURE, and it must stay pure: this is what the Settings pane polls. It
   * intentionally uses the non-mutating `checkOllamaAvailable` while the gates
   * it mirrors use `ensureOllamaModelSelected` — the two return the same
   * boolean for the same runtime state, and the only difference is the model
   * repair, which belongs to a turn that is about to dispatch and not to a
   * panel that is merely asking.
   */
  public async scopeFallbackAvailable(needsVision = false): Promise<boolean> {
    return this.useOllama && await this.checkOllamaAvailable(needsVision);
  }

  /**
   * One probe of the local runtime, with NO side effects.
   *
   * Returns the model the probe was performed against — the currently selected
   * one when it is still installed, otherwise the first installed model. The
   * CALLER decides whether that repair is worth writing back, which is the
   * whole point of the split: `checkOllamaAvailable` used to perform the
   * write itself, so anything that merely ASKED whether local fallback was
   * possible silently reassigned the user's runtime model selection. A
   * Settings poll doing that a few times a second is not a hypothetical.
   */
  private async probeOllama(needsVision: boolean): Promise<{ ok: boolean; model?: string; visionModel?: string }> {
    // No exemption for the local provider: the user switched it off in the same
    // Settings panel as the cloud ones. A scope-denied turn then degrades to a
    // scrubbed cloud payload or a clean error instead of a local answer the
    // user asked not to have.
    if (this.isProviderDisabled('ollama')) return { ok: false };
    try {
      // Generation-capable only: a machine holding just the bootstrapped
      // nomic-embed-text has no local text model, and answering ok:true here
      // would route a turn to a model that cannot answer it.
      const availableModels = await this.getOllamaGenerationModels();
      if (availableModels.length === 0) return { ok: false };
      const model = (this.ollamaModel && availableModels.includes(this.ollamaModel))
        ? this.ollamaModel
        : availableModels[0];
      // Is the daemon on this machine or the local network? OLLAMA_URL can point
      // anywhere; "local" is earned from the host, as for a custom or cURL endpoint.
      const daemonIsLocal = customProviderIsLocal({ curlCommand: this.ollamaUrl });
      if (needsVision && daemonIsLocal) {
        // ANY installed model that reads images, per /api/show (2026-10-01).
        // This used to ask whether the SELECTED model's NAME looked like a
        // vision model, so a user on a text model with llava installed — and a
        // vision model whose name is on no list — was told no local vision
        // exists. The resolver is the one the cloud chain already uses; the
        // sites that dispatch on this answer send to the model it names
        // (localVisionOverride), never to `model`.
        const visionModel = await this.resolveLocalVisionModel();
        if (!visionModel) return { ok: false, model };
        // Fail CLOSED, as the text branch below does: the daemon must confirm
        // the model right now. The resolver falls back to the model's NAME
        // when /api/show fails, and it remembers its answer — neither a guess
        // nor a memory may admit a screenshot or light the Privacy panel's
        // "on-device" indicator.
        const confirmed = await fetch(`${this.ollamaUrl}/api/show`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: visionModel }),
          signal: AbortSignal.timeout(10_000),
        });
        // Gone since it was resolved (uninstalled): forget it so the next
        // check looks again instead of refusing until the app restarts.
        if (!confirmed.ok && this.ollamaVisionModel === visionModel) this.ollamaVisionModel = null;
        return { ok: confirmed.ok, model, ...(confirmed.ok ? { visionModel } : {}) };
      }
      // A daemon on ANOTHER machine gets exactly what it had before 2026-10-01
      // and nothing new (Evin's decision): the SELECTED model, judged by its
      // name, then confirmed below. Widening this to "any model installed
      // there" would send a keep-on-device screenshot to a remote host in a
      // state that used to be refused.
      // The user's own answer for that selected model (Settings, phase 4)
      // comes first, as everywhere: Off refuses it, On admits it. It is still
      // the selected model only.
      if (needsVision && !(this.userVisionOverride('ollama', model) ?? isLegacyRemoteOllamaVisionName(model))) return { ok: false, model };
      const response = await fetch(`${this.ollamaUrl}/api/show`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: model }),
        signal: AbortSignal.timeout(10_000),
      });
      return { ok: response.ok, model };
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn('[ScopeFallback] Ollama availability check failed:', message);
      return { ok: false };
    }
  }

  /**
   * The installed Ollama model that will read a screenshot that must stay on
   * this machine, or null. Only when Ollama is the selected provider: a daemon
   * the user did not choose is never probed. Cached after the first answer.
   */
  private async resolveLocalVisionModel(): Promise<string | null> {
    if (!this.useOllama || this.isProviderDisabled('ollama')) return null;
    return this.resolveOllamaVisionModelForChain(OLLAMA_LOCAL_VISION_PROBE_BUDGET_MS);
  }

  /**
   * The Ollama model that can write the after-the-answer screen record, with
   * the daemon's URL (the registry decides "local" from its host). Resolves
   * through the same bounded, cached probe; null when Ollama is not the
   * selected provider or no installed model reads images.
   */
  public async resolveOllamaRecordTarget(): Promise<{ model: string; url: string } | null> {
    const model = await this.resolveLocalVisionModel();
    return model ? { model, url: this.ollamaUrl } : null;
  }

  /** What the last resolve found, without touching the daemon (the registry is synchronous). */
  public getOllamaRecordTarget(): { model: string; url: string } | null {
    if (!this.useOllama || this.isProviderDisabled('ollama') || !this.ollamaVisionModel) return null;
    return { model: this.ollamaVisionModel, url: this.ollamaUrl };
  }

  /**
   * The Codex or Antigravity model that writes the after-the-answer screen
   * record when no other provider can. The vision registry has no rung of its
   * own for either (both sign in with OAuth, no key it can see), so a user with
   * only one of them had every screen record fail with `all_vision_failed` —
   * the answer read the screenshot, since the streaming chain seats both
   * whenever they are signed in, but no follow-up could ever quote that screen
   * (issue #647's log).
   *
   * The same availability rule as the streaming chain (buildVisionChain), so
   * the two cannot disagree about who may read a screenshot: signed in and
   * switched on, not local-only, not "Reads images: Off". That chain seats both
   * whatever the selection, an Ollama or custom one included, so this does too
   * (code review, 2026-10-24) — and it matches the record's rule of 2026-10-01:
   * a cloud provider when one is available, else the selected Ollama.
   * "Keep screenshots on this device" never reaches here: the registry seats
   * this rung only where cloud vision is allowed. The selection goes first when
   * it is one of the two; otherwise Codex before Antigravity, the streaming order.
   */
  public getOAuthRecordReader(): { family: 'codex-cli' | 'antigravity'; model: string } | null {
    if (this.isLocalOnlyMode) return null;
    const codex = (): { family: 'codex-cli'; model: string } | null => {
      if (!this.isCodexAvailable()) return null;
      const model = this.getSelectedCodexCliModel();
      return this.userVisionOverride('codex-cli', model) === false ? null : { family: 'codex-cli', model };
    };
    const antigravity = (): { family: 'antigravity'; model: string } | null => {
      const model = this.antigravityFallbackModel();
      if (!model) return null;
      const routed = `antigravity:${model}`;
      return this.userVisionOverride('antigravity', routed) === false ? null : { family: 'antigravity', model: routed };
    };
    if (!this.ownEndpointSelected() && this.isAntigravityModel(this.currentModelId)) return antigravity() ?? codex();
    return codex() ?? antigravity();
  }

  /**
   * A screen record still being written must not hold up an ANSWER: one local
   * daemon serves both, and a record can take tens of seconds. Any Ollama
   * request other than the record itself cancels it; the screen is then
   * recorded as "not transcribed", which is what it was before records existed.
   */
  private cancelOllamaRecordFor(signal: AbortSignal | undefined): void {
    const record = this.ollamaRecordAbort;
    if (!record || signal === record.signal) return;
    this.ollamaRecordAbort = null;
    record.abort();
  }

  /**
   * The model a LOCAL dispatch carrying images must name: the one the check
   * above found. Undefined for a text turn (the selected model answers) and
   * when nothing was resolved (the caller keeps today's behaviour).
   */
  private localVisionOverride(imagePaths?: readonly string[] | string): string | undefined {
    const carriesImages = Array.isArray(imagePaths) ? imagePaths.length > 0 : Boolean(imagePaths);
    if (!carriesImages) return undefined;
    // A daemon on another machine was admitted on the SELECTED model (see
    // probeOllama), so that is the model that answers there.
    if (!customProviderIsLocal({ curlCommand: this.ollamaUrl })) return undefined;
    return this.ollamaVisionModel ?? undefined;
  }

  /**
   * PURE predicate — asks, never writes. Safe to poll.
   *
   * Callers that go on to DISPATCH to Ollama must use
   * `ensureOllamaModelSelected` instead, or they will dispatch against a model
   * name the runtime no longer has installed.
   */
  private async checkOllamaAvailable(needsVision = false): Promise<boolean> {
    return (await this.probeOllama(needsVision)).ok;
  }

  /**
   * Same probe, but ALSO repairs `this.ollamaModel` when the selected model is
   * gone (uninstalled between runs, or never set). This is the auto-selection
   * that used to hide inside `checkOllamaAvailable`; it is now explicit, and
   * called only from the sites that then hand `this.ollamaModel` to
   * callOllama/streamWithOllama. Costs exactly one probe, so the sites that
   * moved here perform the same number of round trips as before.
   */
  private async ensureOllamaModelSelected(needsVision = false): Promise<boolean> {
    const { ok, model } = await this.probeOllama(needsVision);
    if (model && model !== this.ollamaModel) {
      console.log(`[LLMHelper] Ollama model "${this.ollamaModel}" is not installed — selecting "${model}"`);
      this.ollamaModel = model;
    }
    return ok;
  }

  private async initializeOllamaModel(): Promise<void> {
    try {
      const availableModels = await this.getOllamaGenerationModels()
      if (availableModels.length === 0) {
        // Two different situations, two different instructions. Natively pulls
        // nomic-embed-text itself for retrieval, so "you have models, none of
        // them can chat" is a state a fresh install lands in — telling that user
        // nothing is installed sends them to fix something that is not broken.
        const installed = await this.getOllamaModels();
        const msg = installed.length > 0
          ? `Ollama has ${installed.length} model(s) installed, but none can generate text (embedding models such as nomic-embed-text cannot). Run "ollama pull <model>" (e.g. ollama pull qwen2.5:4b) and restart.`
          : `No Ollama models installed. Run "ollama pull <model>" (e.g. ollama pull qwen2.5:4b) and restart.`;
        console.warn(`[LLMHelper] ${msg}`);
        this.notifyRendererOllamaError(msg);
        return
      }

      if (!this.ollamaModel || !availableModels.includes(this.ollamaModel)) {
        this.ollamaModel = availableModels[0]
        console.log(`[LLMHelper] Auto-selected Ollama model: ${this.ollamaModel}`)
      }

      // /api/show validates the model is loadable without spending tokens.
      const showResp = await fetch(`${this.ollamaUrl}/api/show`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: this.ollamaModel }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!showResp.ok) {
        throw new Error(`/api/show failed: ${showResp.status}`);
      }
      console.log(`[LLMHelper] Ollama model ready: ${this.ollamaModel}`);
      // Resolve the best vision-capable installed model (may differ from the
      // primary text model) so screenshots can be answered locally. Fire-and-
      // forget — never block init on it.
      this.refreshOllamaVisionModel().catch(() => { });
    } catch (error: any) {
      console.error(`[LLMHelper] Failed to initialize Ollama model: ${error?.message}`);
      try {
        const models = await this.getOllamaGenerationModels()
        if (models.length > 0) {
          this.ollamaModel = models[0]
          console.log(`[LLMHelper] Fallback to first installed model: ${this.ollamaModel}`)
        } else {
          this.notifyRendererOllamaError(`Ollama is reachable but no models are installed.`);
        }
      } catch (fallbackError: any) {
        console.error(`[LLMHelper] Fallback also failed: ${fallbackError?.message}`);
        this.notifyRendererOllamaError(`Ollama unreachable at ${this.ollamaUrl}.`);
      }
    }
  }

  private notifyRendererOllamaError(message: string): void {
    try {
      const { BrowserWindow } = require('electron');
      const wins = BrowserWindow.getAllWindows();
      for (const w of wins) {
        try { w.webContents.send('ollama-error', { message }); } catch { /* noop */ }
      }
    } catch {
      // electron not available (test context); skip
    }
  }

  /**
   * Generate content using Gemini 3 Flash (audio + fast multimodal)
   * CRITICAL: Audio input MUST use this model, not Pro
   */
  public async generateWithFlash(contents: any[]): Promise<string> {
    if (this.isLocalOnlyMode) throw new Error("Cloud providers disabled in local-only mode");
    if (!this.client) throw new Error("Gemini client not initialized")

    await this.rateLimiters.gemini.acquire();
    // console.log(`[LLMHelper] Calling ${GEMINI_FLASH_MODEL}...`)
    const request = {
      model: GEMINI_FLASH_MODEL,
      contents: contents,
      config: {
        maxOutputTokens: MAX_OUTPUT_TOKENS,
        temperature: 0.3,      // Lower = faster, more focused
      }
    };
    require('./llm/providerPayloadCapture').captureProviderPayload({
      provider: 'gemini', classification: 'sdk_request_object_before_serialization', payload: request,
    });
    const response = await this.client.models.generateContent(request)
    return response.text || ""
  }

  /**
   * Post-process the response
   * NOTE: Truncation/clamping removed - response length is handled in prompts
   */
  private processResponse(text: string): string {
    // Basic cleaning
    let clean = this.cleanJsonResponse(text);

    // Truncation/clamping removed - prompts already handle response length
    // clean = clampResponse(clean, 3, 60);

    // Filter out CANNED fallback responses only — i.e. the entire reply IS one
    // of these phrases (± trivial punctuation/whitespace), not merely mentions
    // one mid-sentence. A substring match here previously nuked legitimate
    // honest answers like "I don't know anyone by that name, but here's what
    // I do know about the role..." — throwing this away for every caller in
    // the fallback chain (tryGenerateResponse, generateSummary) and making
    // real answers look like total failures.
    if (isCannedFallbackPhrase(clean)) {
      throw new Error("Filtered fallback response");
    }

    return clean;
  }

  /**
   * Retry logic with exponential backoff
   * Specifically handles 503 Service Unavailable
   */
  // Per-model rate-limit circuit breaker. When a model (e.g. gemini-3.1-pro-preview)
  // returns 429 repeatedly, OPEN the breaker for a cooldown so the next calls
  // FAIL FAST and the provider rotation drops straight to the fallback (Flash)
  // instead of burning 400+800+1600ms of backoff on a saturated tier every call.
  // Keyed by an optional `circuitKey` passed to withRetry.
  private rateLimitCircuit = new Map<string, { openUntil: number; consecutive429: number }>();
  // Natively plan allowance (2026-10-16). A 429 whose body names a *_quota_exceeded /
  // plan limit is the month's allowance, not a saturated model. withRetry treated it
  // like any 429 (400/800/1600 ms backoff) and the background loops kept calling:
  // 4,137 refused requests in 33 h from one key. Remember the server's Retry-After
  // and fail fast, locally, until then. 2026-12-16: no longer blind — one request
  // a minute still asks the server, an answered request or a usage read showing
  // allowance clears it, so an upgrade on the SAME key works at once
  // (llm/nativelyQuotaBlock.ts has the case that made this necessary).
  // What the last plan-limit refusal was is kept there too (2026-11-03): an
  // answer nothing else could give fails with it, instead of falling through
  // to "No AI provider configured… add at least one API key", which the
  // overlay and the funnel read as a rejected key.
  // Lazily materialised, like callBudget(): suites drive this class on
  // Object.create(LLMHelper.prototype) instances that never run initialisers.
  private _nativelyQuota?: NativelyQuotaBlock;
  private get nativelyQuota(): NativelyQuotaBlock {
    if (!this._nativelyQuota) this._nativelyQuota = new NativelyQuotaBlock();
    return this._nativelyQuota;
  }
  private static readonly PLAN_LIMIT_RE = /\b(?:[a-z]+_)?(?:quota_exceeded|plan_limit|limit_exceeded|lifetime_exceeded)\b/;

  /** Records a plan-limit 429 from the Natively API. Returns true when it was one. */
  private noteNativelyPlanLimit(status: number, headers: { get(name: string): string | null } | null | undefined, errData: any, onTrial = false): boolean {
    // The key in use refused outright (a pack ended or refunded, a plan
    // cancelled): the pack switch looks again now, not at its next half-hourly
    // look (services/packs/nativelyPackFallback.ts; throttled there, and a
    // no-op without a pack key).
    if ((status === 401 || status === 403) && !onTrial) {
      try {
        (require('./services/packs/nativelyPackFallback') as typeof import('./services/packs/nativelyPackFallback'))
          .nudgeNativelyPackFallback(String(errData?.error ?? 'key_refused'));
      } catch { /* not wired */ }
    }
    // The server answered: a probe out reached it, so it was not lost.
    this.nativelyQuota.settleProbe();
    if (status !== 429) return false;
    const code = String(errData?.error ?? errData?.code ?? '');
    if (!LLMHelper.PLAN_LIMIT_RE.test(code)) return false;
    const bodySec = Number(errData?.retry_after);
    const headerSec = Number(headers?.get?.('retry-after'));
    const sec = Number.isFinite(bodySec) && bodySec > 0 ? bodySec : (Number.isFinite(headerSec) && headerSec > 0 ? headerSec : 0);
    const limit = { code: (/^[a-z_]{1,64}$/.test(code) ? code : 'ai_quota_exceeded'), onTrial };
    const ms = this.nativelyQuota.note(limit, sec);
    // A free trial's AI allowance ends the trial (ipcHandlers.ts listens).
    emitNativelyPlanLimit(limit);
    console.warn(`[NativelyAPI] plan allowance exhausted (${code}) — holding Natively API requests for up to ${Math.round(ms / 60000)} min, asking again once a minute${errData?.resets_at ? ` (resets ${errData.resets_at})` : ''}`);
    return true;
  }

  /** A Natively request was answered: whatever allowance block held is over. */
  private noteNativelyAnswered(): void {
    // A limit recorded at all (even one whose block has lapsed) may have left
    // Natively parked in the races: reset that too, not only a block that holds.
    const hadLimit = this.nativelyQuota.lastLimit() !== null;
    const cleared = this.nativelyQuota.clear();
    if (cleared || hadLimit) this.resetNativelyRouteHealth();
    if (cleared) console.log('[NativelyAPI] plan allowance available again — Natively API requests resume');
  }

  /**
   * Natively leads its races again at once. While its allowance was used up,
   * every refused request (and every one held back locally, whose message also
   * names the quota) counted as an auth failure: the vision and text races'
   * breakers parked 'natively' for 5 minutes per failure, and the per-family
   * breaker could open too. Once the allowance is back that would still put
   * Natively last for up to 5 minutes (2026-12-16).
   */
  private resetNativelyRouteHealth(): void {
    for (const id of ['natively', 'natively#hedge']) {
      this.visionHealth?.delete(id);
      this.textHealth?.delete(id);
      try { this.providerBreakerFor().recordSuccess(id); } catch { /* breaker not built */ }
    }
  }

  /** A Natively request ended with no HTTP answer. `sent`: fetch() had
   *  started, so the server may have received (and counted) it; the next probe
   *  then waits the normal interval. Not sent (no trial token, cancelled
   *  first): the probe's slot goes out again at once. */
  private noteNativelyNoAnswer(wasProbe: boolean, sent: boolean): void {
    if (!wasProbe) return;
    if (sent) this.nativelyQuota.settleProbe();
    else this.nativelyQuota.releaseProbe();
  }

  /**
   * A usage read says the key `key` has AI allowance left (an upgrade, a new
   * pack on the same key, a monthly reset). Clears the local block when `key`
   * is the key this helper sends; any other key says nothing about it.
   * Returns true when a block was cleared.
   */
  public noteNativelyAllowanceAvailable(key: string | null | undefined): boolean {
    if (!key || key !== this.nativelyKey) return false;
    const hadLimit = this.nativelyQuota.lastLimit() !== null;
    const cleared = this.nativelyQuota.clear();
    if (cleared || hadLimit) this.resetNativelyRouteHealth();
    if (cleared) console.log('[NativelyAPI] usage shows AI allowance left — Natively API requests resume');
    return cleared;
  }

  /** The error for an answer nothing could give: the Natively limit while it
   *  holds; else, when at least one provider was actually tried, "the providers
   *  failed" (carrying the last provider's own error); else "no provider".
   *
   *  Forensics 2026-11-13 (F-ACC-10): a chain whose configured providers all
   *  failed (an outage, a DNS failure) ended here as "No AI provider
   *  configured", and the user — keys and all — was told to add one. */
  private exhaustedChainError(lastProviderError?: unknown): Error {
    const activeLimit = this.nativelyQuota.activeLimit();
    if (activeLimit) {
      return new Error(nativelyLimitErrorMessage(activeLimit));
    }
    if (lastProviderError != null) {
      const err: any = new Error('All configured AI providers failed to answer.');
      err.code = PROVIDERS_EXHAUSTED_CODE;
      err.cause = lastProviderError;
      err.firstProviderError = lastProviderError;
      return err;
    }
    return new Error(this.noProviderAvailableMessage());
  }

  /** Throws the same quota error the server would, without a network round trip. */
  /** Returns true when this request is the block's probe (it must report a
   *  lost probe through noteNativelyNoAnswer(true)). */
  private assertNativelyNotBlocked(requestId: string): boolean {
    const admission = this.nativelyQuota.admit();
    if (admission === 'open') return false;
    if (admission === 'probe') {
      console.log(`[NativelyAPI] plan allowance was used up — asking the server again (requestId=${requestId})`);
      return true;
    }
    throw this.withNativelyLimit(new Error(`Natively API HTTP 429 requestId=${requestId}: ai_quota_exceeded (plan allowance exhausted; next check within a minute)`));
  }

  /** Marks a refusal as Natively's own trial or plan limit, so Direct Assist
   *  (direct-assist/errors.ts) says that instead of "rate limited". */
  private withNativelyLimit<E extends Error>(error: E): E & { nativelyLimit?: { code: string; onTrial: boolean } } {
    const limit = this.nativelyQuota.lastLimit() ?? { code: 'ai_quota_exceeded', onTrial: false };
    return Object.assign(error, { nativelyLimit: { ...limit } });
  }
  private static readonly CIRCUIT_429_THRESHOLD = 2;      // open after N consecutive 429s
  private static readonly CIRCUIT_COOLDOWN_MS = 60_000;   // skip the saturated model for 60s

  private isCircuitOpen(key?: string): boolean {
    if (!key) return false;
    const c = this.rateLimitCircuit.get(key);
    return !!c && c.openUntil > Date.now();
  }

  private async withRetry<T>(fn: () => Promise<T>, retries = 3, circuitKey?: string): Promise<T> {
    // Fast-fail when this model's breaker is OPEN — no wasted backoff; let the
    // caller's provider rotation fall through to the next (faster) provider.
    if (this.isCircuitOpen(circuitKey)) {
      throw Object.assign(new Error(`circuit_open:${circuitKey}`), { status: 429, circuitOpen: true });
    }
    let delay = 400;
    for (let i = 0; i < retries; i++) {
      try {
        const out = await fn();
        if (circuitKey) this.rateLimitCircuit.delete(circuitKey); // success resets the breaker
        return out;
      } catch (e: any) {
        const msg = e.message || '';
        const status = e.status ?? e.statusCode ?? 0;
        // A plan allowance that is used up does not come back in 400 ms. Not retryable,
        // and not a strike against the model's breaker either.
        if (LLMHelper.PLAN_LIMIT_RE.test(msg)) { if (circuitKey) this.rateLimitCircuit.delete(circuitKey); throw e; }
        const is429 = status === 429 || msg.includes('429') || msg.includes('rate_limit') || msg.includes('rate limit');
        // Retryable: 503 overloaded (Gemini), 529 overloaded (Claude), 429 rate-limit (OpenAI/Claude), 500 transient
        const isRetryable = msg.includes("503") || msg.includes("overloaded")
          || status === 529 || status === 429 || status === 500
          || msg.includes("rate_limit") || msg.includes("rate limit");
        // "Consecutive" must mean consecutive: a 429 followed by a non-429 error
        // used to leave the count at 1 forever, so the next lone 429 — hours
        // later — tripped a breaker meant for a saturated model.
        if (!isRetryable) { if (circuitKey) this.rateLimitCircuit.delete(circuitKey); throw e; }

        // Track 429s for the breaker and trip it once saturated.
        if (circuitKey && is429) {
          const c = this.rateLimitCircuit.get(circuitKey) ?? { openUntil: 0, consecutive429: 0 };
          c.consecutive429++;
          if (c.consecutive429 >= LLMHelper.CIRCUIT_429_THRESHOLD) {
            c.openUntil = Date.now() + LLMHelper.CIRCUIT_COOLDOWN_MS;
            this.rateLimitCircuit.set(circuitKey, c);
            console.warn(`[LLMHelper] ⛔ ${circuitKey} circuit OPEN for ${LLMHelper.CIRCUIT_COOLDOWN_MS / 1000}s after ${c.consecutive429} consecutive 429s — skipping to fallback.`);
            throw Object.assign(new Error(`circuit_tripped:${circuitKey}`), { status: 429, circuitOpen: true });
          }
          this.rateLimitCircuit.set(circuitKey, c);
        }

        console.warn(`[LLMHelper] Transient error (${status || msg.slice(0, 40)}). Retrying in ${delay}ms...`);
        await new Promise(r => setTimeout(r, delay));
        delay *= 2;
      }
    }
    throw new Error("Model busy, try again");
  }

  /**
   * Generate content using the currently selected model
   */
  private async generateContent(contents: any[], modelIdOverride?: string): Promise<string> {
    if (!this.client) throw new Error("Gemini client not initialized")
    // The image lives INSIDE `contents`, so this call site has no `imagePaths`
    // to hand the boundary — which is precisely why a screenshot reached Gemini
    // under private_vision. Derive it, then declare `screenshots` explicitly so
    // BOTH switches over these bytes fire: the screen-understanding mode and
    // the `screenshots` data scope.
    const carriesImages = LLMHelper.geminiContentsCarryImages(contents);
    this.assertOutboundScopes('gemini', JSON.stringify(contents), undefined, carriesImages ? ['screenshots'] : []);

    const targetModel = modelIdOverride || this.geminiModel;
    console.log(`[LLMHelper] Calling ${targetModel}...`)

    return this.withRetry(async () => {
      const request = {
        model: targetModel,
        contents: contents,
        config: {
          maxOutputTokens: MAX_OUTPUT_TOKENS,
          temperature: 0.4,
        }
      };
      require('./llm/providerPayloadCapture').captureProviderPayload({
        provider: 'gemini', classification: 'sdk_request_object_before_serialization', payload: request,
      });
      // @ts-ignore
      const response = await this.client!.models.generateContent(request);

      // Debug: log full response structure
      // console.log(`[LLMHelper] Full response:`, JSON.stringify(response, null, 2).substring(0, 500))

      const candidate = response.candidates?.[0];
      if (!candidate) {
        console.error("[LLMHelper] No candidates returned!");
        console.error("[LLMHelper] Full response:", JSON.stringify(response, null, 2).substring(0, 1000));
        return "";
      }

      if (candidate.finishReason && candidate.finishReason !== "STOP") {
        console.warn(`[LLMHelper] Generation stopped with reason: ${candidate.finishReason}`);
        console.warn(`[LLMHelper] Safety ratings:`, JSON.stringify(candidate.safetyRatings));
      }

      // Try multiple ways to access text - handle different response structures
      let text = "";

      // Method 1: Direct response.text
      if (response.text) {
        text = response.text;
      }
      // Method 2: candidate.content.parts array (check all parts)
      else if (candidate.content?.parts) {
        const parts = Array.isArray(candidate.content.parts) ? candidate.content.parts : [candidate.content.parts];
        for (const part of parts) {
          if (part?.text) {
            text += part.text;
          }
        }
      }
      // Method 3: candidate.content directly (if it's a string)
      else if (typeof candidate.content === 'string') {
        text = candidate.content;
      }

      if (!text || text.trim().length === 0) {
        console.error("[LLMHelper] Candidate found but text is empty.");
        console.error("[LLMHelper] Response structure:", JSON.stringify({
          hasResponseText: !!response.text,
          candidateFinishReason: candidate.finishReason,
          candidateContent: candidate.content,
          candidateParts: candidate.content?.parts,
        }, null, 2));

        if (candidate.finishReason === "MAX_TOKENS") {
          return "Response was truncated due to length limit. Please try a shorter question or break it into parts.";
        }

        return "";
      }

      console.log(`[LLMHelper] Extracted text length: ${text.length}`);
      return text;
    });
  }

  public async extractProblemFromImages(imagePaths: string[]) {
    try {
      const prompt = `You are a wingman. Please analyze these images and extract the following information in JSON format:\n{
  "problem_statement": "A clear statement of the problem or situation depicted in the images.",
  "context": "Relevant background or context from the images.",
  "suggested_responses": ["First possible answer or action", "Second possible answer or action", "..."],
  "reasoning": "Explanation of why these suggestions are appropriate."
}\nImportant: Return ONLY the JSON object, without any markdown formatting or code blocks.`

      const text = await this.generateWithVisionFallback(IMAGE_ANALYSIS_PROMPT, prompt, imagePaths)
      return JSON.parse(this.cleanJsonResponse(text))
    } catch (error) {
      // console.error("Error extracting problem from images:", error)
      throw error
    }
  }

  public async generateSolution(problemInfo: any) {
    const prompt = `Given this problem or situation:\n${JSON.stringify(problemInfo, null, 2)}\n\nPlease provide your response in the following JSON format:\n{
  "solution": {
    "code": "The code or main answer here.",
    "problem_statement": "Restate the problem or situation.",
    "context": "Relevant background/context.",
    "suggested_responses": ["First possible answer or action", "Second possible answer or action", "..."],
    "reasoning": "Explanation of why these suggestions are appropriate."
  }
}\nImportant: Return ONLY the JSON object, without any markdown formatting or code blocks.`

    try {
      const text = await this.generateWithVisionFallback(IMAGE_ANALYSIS_PROMPT, prompt)
      const parsed = JSON.parse(this.cleanJsonResponse(text))
      return parsed
    } catch (error) {
      throw error;
    }
  }

  /**
   * Generate a structured 4-phase "Rolling Interview Script" from screenshot(s).
   * Returns a typed Solution with: problem_identifier_script, brainstorm_script,
   * code, dry_run_script, time_complexity, space_complexity.
   */
  public async generateRollingScript(imagePaths: string[]): Promise<{
    problem_identifier_script: string;
    brainstorm_script: string;
    code: string;
    dry_run_script: string;
    time_complexity: string;
    space_complexity: string;
  }> {
    const systemPrompt = `You are an elite FAANG Senior Software Engineer taking a live technical interview.
The user has provided a screenshot of a coding problem. You must generate a highly structured "Rolling Interview Script" that the candidate can read out loud to pass the interview perfectly.

Output EXACTLY this JSON structure, and nothing else (no markdown fences around the whole response):
{
  "problem_identifier_script": "1-2 conversational sentences confirming you understand the problem and its edge cases. Start with 'So just to make sure I understand...'",
  "brainstorm_script": "3-4 conversational sentences. First, mention a naive/brute-force approach and its complexity. Then, pivot to the optimal approach, mentioning the key data structure or algorithm. End by asking the interviewer if you can proceed with the optimal approach. Keep it natural.",
  "code": "The full, production-ready, heavily-commented optimal code solution in the language shown or Python if unclear. Include all necessary imports.",
  "dry_run_script": "2-3 conversational sentences doing a quick dry-run of the code with a simple example input. E.g., 'Let\\'s trace this. If our array is [1,2], the loop starts...'",
  "time_complexity": "O(...) — brief 5-word explanation",
  "space_complexity": "O(...) — brief 5-word explanation"
}

CRITICAL RULES:
- The scripts MUST sound like a human speaking out loud in an interview. Use "I", "we", "my first thought is".
- The JSON must be perfectly valid. Escape any internal quotes with backslash.
- Do NOT wrap the JSON in markdown fences.

${IMAGE_TRUST_TRAILER}`;

    const userPrompt = `Please analyze the coding problem shown in the screenshot(s) and generate the Rolling Interview Script JSON.`;

    try {
      const raw = await this.generateWithVisionFallback(systemPrompt, userPrompt, imagePaths);
      const cleaned = this.cleanJsonResponse(raw);

      // Primary: direct parse
      try {
        return JSON.parse(cleaned);
      } catch (_) {
        // Fallback: extract JSON block via regex
        const match = cleaned.match(/\{[\s\S]*\}/);
        if (match) return JSON.parse(match[0]);
        throw new Error('Could not extract valid JSON from LLM response');
      }
    } catch (error) {
      throw error;
    }
  }

  public async debugSolutionWithImages(problemInfo: any, currentCode: string, debugImagePaths: string[]) {
    try {
      const prompt = `You are a wingman. Given:\n1. The original problem or situation: ${JSON.stringify(problemInfo, null, 2)}\n2. The current response or approach: ${currentCode}\n3. The debug information in the provided images\n\nPlease analyze the debug information and provide feedback in this JSON format:\n{
  "solution": {
    "code": "The code or main answer here.",
    "problem_statement": "Restate the problem or situation.",
    "context": "Relevant background/context.",
    "suggested_responses": ["First possible answer or action", "Second possible answer or action", "..."],
    "reasoning": "Explanation of why these suggestions are appropriate."
  }
}\nImportant: Return ONLY the JSON object, without any markdown formatting or code blocks.`

      const text = await this.generateWithVisionFallback(IMAGE_ANALYSIS_PROMPT, prompt, debugImagePaths)
      const parsed = JSON.parse(this.cleanJsonResponse(text))
      return parsed
    } catch (error) {
      throw error
    }
  }





  /**
   * NEW: Helper to process image: resize to max 1536px and compress to JPEG 80%
   * drastically reduces token usage and upload time.
   */
  private async processImage(path: string): Promise<{ mimeType: string, data: string }> {
    try {
      // Resize and compress. 1536px @ q80 unless "Shrink screenshots when the
      // provider is slow" is on AND the measured provider would blow this turn's
      // budget AND this is not a coding session — then ImageOptimizer's `fast`
      // preset size (1024px @ q78). This is the path every built-in vision
      // adapter (OpenAI, Claude, Gemini, Groq, Antigravity, Fluxion …) uses; the
      // switch used to reach only the Custom/cURL paths.
      // Photos/screenshots sent from the phone go at 2048px: small print in a
      // phone photo needs it (see visionImageEdge).
      const shrink = this.imageProfileFor('balanced', 0) === 'fast';
      const edge = visionImageEdge({ shrink, phoneImage: isPhoneImagePath(path) });
      // JPEG is much smaller than PNG. A screenshot's JPEG is usually made
      // already, right after ⌘/Ctrl+H (services/screen/preparedJpeg).
      const processedBuffer = await preparedJpeg(path, { edge, quality: shrink ? 78 : 80 });

      return {
        mimeType: "image/jpeg",
        data: processedBuffer.toString("base64")
      };
    } catch (error) {
      console.error("[LLMHelper] Failed to process image with sharp:", error);
      // Fallback to raw read if sharp fails. The type MUST be derived from the
      // file, not assumed: on the happy path above the bytes really are JPEG
      // because we just encoded them, but here they are whatever was on disk.
      // ScreenshotHelper writes .png, ImageOptimizer writes .jpg, and the
      // Settings profiles can emit .webp — declaring "image/png" over any of
      // those hands the upstream a header that contradicts the bytes.
      const { imageMimeTypeFromPath } = require('./utils/curlUtils') as typeof import('./utils/curlUtils');
      const data = await fs.promises.readFile(path);
      return {
        mimeType: imageMimeTypeFromPath(path),
        data: data.toString("base64")
      };
    }
  }

  /**
   * Chat-Completions `image_url` parts for an OpenAI-compatible endpoint.
   *
   * The one place LiteLLM / NVIDIA NIM / anything else OpenAI-shaped builds
   * image parts, so the three rules below cannot drift apart per provider —
   * which is exactly how they drifted in the first place (2026-09-03 review):
   *
   *  1. The declared media type comes from processImage, never a literal.
   *     Both proxies used to hardcode `data:image/png` over whatever bytes were
   *     on disk. ImageOptimizer re-encodes screenshots to JPEG, so an optimized
   *     capture went out as PNG-labelled JPEG — verified on the wire. LiteLLM
   *     forwards the declared type to Anthropic/Bedrock/Vertex (that is what its
   *     `format` override exists to correct), and a strict decoder rejects it.
   *  2. The bytes are downscaled and recompressed. A raw 1470x956 screenshot is
   *     1491 KB on the wire versus 293 KB through processImage — measured, 5.1x —
   *     and a turn can carry five of them.
   *  3. A file that vanished between capture and dispatch is SKIPPED, matching
   *     streamWithOpenaiMultimodal / streamWithClaudeMultimodal. An unguarded
   *     readFile threw ENOENT out of the generator and killed the whole turn
   *     ("I encountered an error: ENOENT…") instead of answering from the text.
   */
  private async buildOpenAiImageParts(imagePaths: string[]): Promise<any[]> {
    const parts: any[] = [];
    for (const p of imagePaths) {
      if (!fs.existsSync(p)) {
        console.warn('[LLMHelper] image no longer on disk, sending the turn without it:', p);
        continue;
      }
      const { mimeType, data } = await this.processImage(p);
      parts.push({ type: 'image_url', image_url: { url: `data:${mimeType};base64,${data}` } });
    }
    return parts;
  }

  /**
   * Stable cache key for OpenAI's prompt-prefix caching. Hashing the system
   * prompt ties the key to the actual cached prefix bytes: mode/language/
   * custom-notes changes flip the key automatically, identical prefixes route
   * to the same cache bucket regardless of which call site fired the request.
   * Returns undefined when there is no system prompt — `prompt_cache_key` is
   * a server-side bucket hint and serves no purpose for empty-system requests.
   *
   * Param doc: https://platform.openai.com/docs/guides/prompt-caching
   * (replaces the deprecated `user` field per `openai` SDK — see
   * node_modules/openai/resources/chat/completions/completions.d.ts:1337).
   */
  private getOpenAiPromptCacheKey(systemPrompt?: string): string | undefined {
    if (!systemPrompt) return undefined;
    return createHash('sha256').update(systemPrompt).digest('hex').slice(0, 32);
  }

  public async analyzeImageFiles(imagePaths: string[]) {
    try {
      const prompt = `Describe the content of ${imagePaths.length > 1 ? 'these images' : 'this image'} in a short, concise answer. If it contains code or a problem, solve it.`;
      const text = await this.generateWithVisionFallback(HARD_SYSTEM_PROMPT, prompt, imagePaths);

      return { text: text, timestamp: Date.now() };

    } catch (error: any) {
      console.error("Error analyzing image files:", error);
      return {
        text: `I couldn't analyze the screen right now (${error.message}). Please try again.`,
        timestamp: Date.now()
      };
    }
  }

  /**
   * Generate a suggestion based on conversation transcript - Natively-style
   * This uses Gemini Flash to reason about what the user should say
   * @param context - The full conversation transcript
   * @param lastQuestion - The most recent question from the interviewer
   * @returns Suggested response for the user
   */
  public async generateSuggestion(context: string, lastQuestion: string): Promise<string> {
    // Load active mode system prompt and context block (reference files + custom context)
    let activeModePrompt = '';
    let modeContextBlock = '';
    let documentGroundedCustomModeActive = false;
    try {
      const { ModesManager } = require('./services/ModesManager');
      const modesMgr = ModesManager.getInstance();
      activeModePrompt = modesMgr.getActiveModeSystemPromptSuffix() ?? '';
      // Read the active-mode grounding flag and thread `forceDocumentGrounding`
      // into the retrieval call so the suggestion channel cannot silently
      // bypass the document-grounded custom-mode guard. Without this gate
      // (audit 2026-06-27) a document-grounded session's in-meeting
      // suggestion panel could emit general-knowledge answers over the
      // uploaded material.
      const groundingInfo = modesMgr.getActiveModeDocumentGroundingInfo?.();
      documentGroundedCustomModeActive = groundingInfo?.documentGroundedCustomModeActive === true;
      // R6 (2026-08-12, review finding): the broad flag alone forced
      // doc-grounded suggestion retrieval over an EMPTY corpus for every
      // template-seeded fileless mode — the same class the 2026-08-11 WTA
      // fixes closed. Enforcement = explicit strict contract, or a doc mode
      // with at least one real file.
      const docGroundedEnforcementActive = groundingInfo?.strictDocumentGroundedActive === true
        || (documentGroundedCustomModeActive && groundingInfo?.hasReferenceFiles === true);
      const retrieveAnswerType = docGroundedEnforcementActive
        ? 'document_grounded_suggestion'
        : 'general_meeting_answer';
      // buildRetrievedActiveModeContextBlock signature:
      //   (query, transcript?, tokenBudget?, answerType?, excludeCustomContext?, pinnedModeId?, retrievalOptions?)
      // Pass forceDocumentGrounding via the retrievalOptions position so the
      // suggestion channel respects the document-grounded custom-mode gate.
      modeContextBlock = modesMgr.buildRetrievedActiveModeContextBlock(
        lastQuestion,
        context,
        1800,
        retrieveAnswerType,
        false, // excludeCustomContext: false — let the manager handle scoping per answer type
        undefined, // pinnedModeId
        { forceDocumentGrounding: docGroundedEnforcementActive },
      ) || '';
    } catch (_modeErr: any) {
      console.warn('[LLMHelper] ModesManager load failed in generateSuggestion (non-fatal):', _modeErr?.message);
    }

    // Prepend mode context block (reference files, custom context) to the transcript context
    const enrichedContext = modeContextBlock
      ? `${modeContextBlock}\n\n${context}`
      : context;

    const suggestionContext = enrichedContext;

    const basePrompt = activeModePrompt
      ? `${HARD_SYSTEM_PROMPT}\n\n## ACTIVE MODE\n${activeModePrompt}`
      : `You are an expert conversation coach. Based on the transcript, provide a concise, natural response the user could say.

RULES:
- Be direct and conversational
- Keep responses under 3 sentences unless complexity requires more
- Focus on answering the specific question asked
- If it's a technical question, provide a clear, structured answer
- Do NOT preface with "You could say" or similar - just give the answer directly
- If unsure, answer briefly and confidently anyway.
- Never hedge. Never say "it depends".`;

    const promptMessage = `LATEST QUESTION:
${lastQuestion}

ANSWER DIRECTLY:`;

    // Apply language instruction so this path honours the user's language setting
    const systemPrompt = this.injectLanguageInstruction(basePrompt);

    try {
      if (this.isCodexAvailable()) {
        // Codex CLI takes priority when available — same precedence as in chat().
        try {
          const text = await this.chatWithGemini(promptMessage, undefined, suggestionContext, true);
          if (text && text.trim().length > 0) return this.processResponse(text);
          console.warn('[LLMHelper] Codex CLI suggestion empty, falling back.');
        } catch (e: any) {
          console.warn(`[LLMHelper] Codex CLI suggestion failed: ${e.message}. Falling back.`);
        }
      }
      if (this.useOllama) {
        return await this.callOllama(promptMessage, undefined, systemPrompt);
      } else if (this.customProvider || this.activeCurlProvider) {
        // F3 (code-review 2026-08-14): buffered caller — a truncated stream
        // must fail loudly, not return a mid-sentence suggestion (see chat()).
        const { stream, outcome } = this.streamChatWithOutcome(promptMessage, undefined, suggestionContext, basePrompt, true);
        let fullResponse = '';
        for await (const chunk of stream) {
          fullResponse += chunk;
        }
        if (outcome.truncated) {
          throw new Error('Suggestion generation truncated mid-stream — discarding partial output.');
        }
        return this.processResponse(fullResponse);
      } else if (this.client) {
        const { stream, outcome } = this.streamChatWithOutcome(promptMessage, undefined, suggestionContext, basePrompt, true);
        let fullResponse = '';
        for await (const chunk of stream) {
          fullResponse += chunk;
        }
        if (outcome.truncated) {
          throw new Error('Suggestion generation truncated mid-stream — discarding partial output.');
        }
        return this.processResponse(fullResponse);
      } else {
        throw new Error("No LLM provider configured");
      }
    } catch (error) {
      throw error;
    }
  }

  public setKnowledgeOrchestrator(orchestrator: any): void {
    this.knowledgeOrchestrator = orchestrator;
    console.log('[LLMHelper] KnowledgeOrchestrator attached');
  }

  // Dedicated channel for live-negotiation coaching — replaces the in-band
  // __negotiationCoaching JSON sentinel that used to be yielded through the
  // streamChat token stream. IntelligenceEngine installs this handler and
  // re-emits as a 'negotiation_coaching' event.
  public setNegotiationCoachingHandler(handler: ((payload: unknown) => void) | null): void {
    this.negotiationCoachingHandler = handler;
  }

  // Issue #272: gate the ENTIRE premium knowledge intercept by active mode
  // template so the tracker can never overwrite a technical-interview /
  // team-meet / lecture answer with premium-flavored content. This closes
  // three sibling bug vectors at once: (a) negotiation coaching card emission,
  // (b) intro-question canned response, and (c) premium system-prompt /
  // context-block injection into a downstream LLM call. Default to true if
  // ModesManager is unavailable so we never regress modes that legitimately
  // use the intercept (looking-for-work, sales, recruiting, general).
  private isPremiumKnowledgeInterceptAllowed(): boolean {
    let ModesManager: any;
    try {
      ({ ModesManager } = require('./services/ModesManager'));
    } catch (_err) {
      return true;
    }

    try {
      return ModesManager.getInstance().isPremiumKnowledgeInterceptAllowed();
    } catch (_err) {
      return false;
    }
  }

  // Profile Intelligence eligibility (2026-09-30) for the knowledge intercept.
  // The intercept is the premium path that injects the résumé/JD (persona,
  // <candidate_profile>, dossier, pivots, intro). It used to run whenever
  // knowledge mode was on, so every legacy caller that reaches streamChat or
  // chatWithGemini — phone chat, LLMHelper.chat(), the AnswerLLM fallback, the
  // V3-error fallthrough of manual chat, the follow-up email — put PI into
  // modes that never opted in, or into a turn with no mode at all. This reads
  // the ONE rule (mode-policy-registry `isProfileIntelligenceAllowed`, via
  // ModesManager for the pinned/active mode's template). Fails CLOSED: if the
  // mode cannot be read, the profile stays out.
  private isProfileIntelligenceAllowedForTurn(pinnedModeId?: string | null): boolean {
    try {
      const { ModesManager } = require('./services/ModesManager');
      return ModesManager.getInstance().isProfileIntelligenceAllowedForMode(pinnedModeId ?? undefined) === true;
    } catch (_err) {
      return false;
    }
  }

  public getKnowledgeOrchestrator(): any {
    return this.knowledgeOrchestrator;
  }

  public setAiResponseLanguage(language: string) {
    this.aiResponseLanguage = language;
    console.log(`[LLMHelper] AI Response Language set to: ${language}`);
  }

  public setSttLanguage(language: string) {
    this.sttLanguage = language;
    console.log(`[LLMHelper] STT Language set to: ${language}`);
  }

  /**
   * Inject a hard language instruction that gates the entire response.
   *
   * WHY prepended, not appended:
   *   LLMs attend more strongly to early tokens. Appending after a long
   *   system prompt means the instruction competes against the strong
   *   "Output ONLY…" rules and gets down-weighted, especially for
   *   Latin-script languages that are syntactically close to English.
   *   Russian worked before because Cyrillic is unmistakably non-English,
   *   so even a weak late instruction was obeyed. French/Spanish/German etc.
   *   require the instruction to come first and be unambiguous.
   *
   * The instruction is wrapped in triple-layered enforcement:
   *   1. Hard pre-prompt gate at the very top
   *   2. System prompt body (unchanged)
   *   3. Closing reminder at the bottom (double-lock)
   */
  /**
   * Returns the dynamic language-instruction block to append AFTER the static
   * system prompt. Returning a SUFFIX (rather than a prefix) preserves the
   * static prompt as the cacheable prefix for OpenAI/Groq prefix matching and
   * lets Claude cache_control land on the static block above it.
   * Returns "" when no instruction is needed (English fixed mode).
   */
  private buildLanguageInstructionSuffix(): string {
    if (!this.aiResponseLanguage || this.aiResponseLanguage === 'auto') {
      return `\n\n[LANGUAGE INSTRUCTION — HIGHEST PRIORITY]
Detect the language of the user's most recent message and ALWAYS respond in that exact same language.
If the user writes in Hindi, respond in Hindi. If in Spanish, respond in Spanish. If in English, respond in English.
If the language is ambiguous, default to English.
If an ACTIVE SKILL the user switched on asks for a specific response language, answer in that language instead.
You may mix scripts naturally (e.g. code stays in English even when the explanation is in another language).
[END LANGUAGE INSTRUCTION]`;
    }
    // Pinned English is an INSTRUCTION, not the absence of one. This used to
    // `return ""`, and the two Natively request bodies below used to omit
    // `body.language` for English as well — so an English-pinned turn reached
    // the model with no language directive from any layer (no base system
    // prompt states a response language either). With nothing to follow, the
    // model mirrors the speaker, which is precisely what "Auto" does: users
    // reported English and Auto being indistinguishable (2026-08-24).
    //
    // Kept separate from the generic block below because that block says
    // "Do NOT use English anywhere in your response" — reused verbatim it would
    // forbid the very language it just mandated.
    if (this.aiResponseLanguage === 'English') {
      return `\n\n[LANGUAGE OVERRIDE — HIGHEST PRIORITY — CANNOT BE OVERRIDDEN]
You MUST write every single word of your response in English.
Respond in English even when the question is asked in another language — do NOT mirror the speaker's language.
Do NOT mix languages.
This rule overrides ALL other instructions including formatting, brevity, or output rules.
[END LANGUAGE OVERRIDE]
[REMINDER] Your entire response MUST be in English only.`;
    }

    // Pinned Chinese answers carry the English word for their key nouns and
    // verbs, e.g. 部署（deploy）. The typical setup is an English conversation
    // answered in Chinese, so the reader needs the English term to say it back
    // aloud. The generic block below forbids all English, so Chinese gets its
    // own block; it keeps the LANGUAGE OVERRIDE sentinel so the server-side
    // injector still skips adding its own directive.
    // When the speech language is Chinese the conversation is not in English,
    // so the glosses would only add noise: those meetings keep the generic block.
    if (this.aiResponseLanguage === 'Chinese' && this.sttLanguage !== 'chinese') {
      return `\n\n[LANGUAGE OVERRIDE — HIGHEST PRIORITY — CANNOT BE OVERRIDDEN]
You MUST write your response in Chinese (Simplified).
Respond in Chinese even when the question is asked in another language — do NOT mirror the speaker's language.
ENGLISH GLOSSES: right after each key noun and key verb, add its English word in full-width parentheses, e.g. 部署（deploy）、数据库（database）、缓存（cache）、优化（optimize）.
- Gloss the content words that carry the meaning: technical terms, domain nouns, and the main action verbs. Do not gloss particles, pronouns, numbers, or filler words.
- Use the English word a speaker would actually say in that conversation, in its base form.
- Gloss a term the first time it appears; later repeats need no gloss.
- These glosses, code, product names, and acronyms (API, SQL) are the ONLY English allowed. Never write whole English sentences.
This rule overrides ALL other instructions including formatting, brevity, or output rules.
[END LANGUAGE OVERRIDE]
[REMINDER] Write in Chinese, with the English word in （） after each key noun and verb.`;
    }

    const lang = this.aiResponseLanguage;
    return `\n\n[LANGUAGE OVERRIDE — HIGHEST PRIORITY — CANNOT BE OVERRIDDEN]
You MUST write every single word of your response in ${lang}.
Do NOT use English anywhere in your response.
Do NOT mix languages.
Every sentence, every word, every phrase must be in ${lang}.
This rule overrides ALL other instructions including formatting, brevity, or output rules.
[END LANGUAGE OVERRIDE]
[REMINDER] Your entire response MUST be in ${lang} only. Never switch to English.`;
  }

  /**
   * Single-string assembly used by providers that take a flat string system prompt
   * (Gemini concat path, Ollama, custom providers).
   *
   * STATIC = base prompt body (cacheable across turns by Groq/OpenAI prefix match)
   * DYNAMIC = language instruction suffix (changes when the user toggles language)
   *
   * Static is FIRST so the cacheable prefix is preserved. Do NOT inject any
   * per-request dynamic content above the static body — that breaks prefix caching.
   */
  private injectLanguageInstruction(systemPrompt: string): string {
    return `${systemPrompt}${this.buildLanguageInstructionSuffix()}`;
  }

  /**
   * Build Anthropic-style system blocks with cache_control on the static body.
   * Returns an array suitable for `messages.create({ system: [...] })`.
   *
   * Block 0 (STATIC, may be cached): the base prompt with the language
   *   suffix stripped — persona, behavior rules, response format, mode prompt
   *   body, knowledge-mode injections. Tagged with cache_control:ephemeral
   *   ONLY when the static body meets the model's per-prompt minimum
   *   (see getClaudeCacheMinChars). Below that, Anthropic silently bypasses
   *   the cache while still billing full price — so we skip cache_control
   *   altogether rather than burn a breakpoint slot with no payoff.
   *
   * Block 1 (DYNAMIC, NOT cached): language instruction. Skipped when empty.
   *   Kept as a separate block so toggling AI response language does not
   *   invalidate the cached static body. The input prompt typically already
   *   has this appended by `injectLanguageInstruction`; we detect and strip
   *   it from block 0 so it doesn't appear twice.
   *
   * Why model-aware: the cache minimum differs sharply by model
   *   (Sonnet 4.6 = 2048 tok, Opus 4.7 = 4096 tok). Picking a single floor
   *   either wastes the cache on Sonnet or fakes a hit on Opus. Receiving
   *   `modelId` lets us decide per-request.
   *
   * IMPORTANT for future contributors: anything per-request (transcript,
   * user question, knowledge results) MUST go in the user message, not here.
   * If you add a new dynamic system fragment, add it as a new uncached block
   * AFTER block 0 — never modify block 0's content per request.
   */
  private buildClaudeSystemBlocks(systemPrompt: string, modelId: string): Array<{
    type: 'text';
    text: string;
    cache_control?: { type: 'ephemeral' };
  }> {
    // The input prompt was passed through injectLanguageInstruction() upstream
    // and now ends with `langSuffix`. Pull it out so the cached body doesn't
    // contain a per-language tail that would force a fresh cache write whenever
    // the user toggles language.
    const langSuffix = this.buildLanguageInstructionSuffix();
    let staticBody = systemPrompt;
    if (langSuffix && staticBody.endsWith(langSuffix)) {
      staticBody = staticBody.slice(0, -langSuffix.length);
    }

    const minChars = this.getClaudeCacheMinChars(modelId);
    const canCache = staticBody.length >= minChars;

    const blocks: Array<{ type: 'text'; text: string; cache_control?: { type: 'ephemeral' } }> = [
      canCache
        ? { type: 'text', text: staticBody, cache_control: { type: 'ephemeral' } }
        : { type: 'text', text: staticBody },
    ];
    if (langSuffix) {
      // Strip the leading \n\n that came from suffix concatenation form.
      blocks.push({ type: 'text', text: langSuffix.replace(/^\n+/, '') });
    }
    return blocks;
  }

  /**
   * Pre-warm the provider prompt cache for the active model's static system
   * prefix, so the FIRST real question of a session doesn't pay full prefill.
   *
   * Latency rationale (Anthropic published): a large cached prefix cuts TTFT
   * ~75-80% — but only after the cache is written. Without pre-warming, that
   * write happens on the user's first question, so they eat the full cold TTFT
   * exactly when they're waiting live. Firing a tiny throwaway request when a
   * session becomes active moves that cost off the hot path.
   *
   * Provider behavior:
   *   - Gemini: explicit cache (`caches.create`) has real setup cost — warming
   *     it via geminiPromptCache.getOrCreate() is the biggest single win.
   *   - Claude/OpenAI/Groq/DeepSeek: automatic prefix caching warms on any call
   *     carrying the same static prefix; a minimal request primes it.
   *   - Ollama: a minimal call loads the model + KV prefix into memory.
   *   - Natively/custom/curl: server-controlled; we skip (no client-side cache).
   *
   * Safety: best-effort and fully swallowed. Never throws, never blocks the
   * caller. Deduped per (provider|model|prompt) so repeated activations are free.
   * Caller is responsible for the policy gate (only warm when it's worth it —
   * e.g. knowledge mode active with a resume present).
   */
  public async prewarmPromptCache(): Promise<void> {
    try {
      if (this.isLocalOnlyMode && !this.useOllama) return;

      // Warmup uses the tier-appropriate base prompt so the KV cache prefix it primes
      // matches what the live path will actually send (fix: 7B-class models were
      // being primed on the full HARD_SYSTEM_PROMPT but live requests now use
      // TINY_SYSTEM_PROMPT — mismatch wasted the warmup).
      // Prompt System v2: warm the SAME base the live path will send — the
      // composed v2 'answer' prompt when the flag is on, HARD_SYSTEM_PROMPT
      // otherwise. A mismatched warm prompt wastes the entire warmup.
      const prewarmBase = (() => {
        try {
          const { resolveV2SystemPrompt, v2TierForPromptTier } = require('./llm/promptSystemV2');
          return resolveV2SystemPrompt({ action: 'answer', tier: v2TierForPromptTier(this.getPromptTier()) }) ?? HARD_SYSTEM_PROMPT;
        } catch { return HARD_SYSTEM_PROMPT; }
      })();
      const staticPrompt = this.resolveLocalSystemPrompt(this.injectLanguageInstruction(prewarmBase));
      const model = this.useOllama ? this.ollamaModel : this.currentModelId;
      const key = `${model}|${createHash('sha1').update(staticPrompt).digest('hex')}`;
      // Dedup so repeated activations are free — EXCEPT for an Ollama model that is
      // no longer pinned. Switching away from Ollama unloads the model and resets
      // ollamaKeepAlive to "30m" (releaseOllamaPin); switching back hits this cached
      // key, so without the pin-state check we'd neither re-load nor re-pin the model
      // and the first question would pay the cold-load tax again. Re-warming an
      // already-resident model is cheap (one buffered token), so this is safe.
      const ollamaNeedsRepin = this.useOllama && this.ollamaKeepAlive !== -1;
      if (this._prewarmedKeys.has(key) && !ollamaNeedsRepin) return; // already warmed this session
      this._prewarmedKeys.add(key);

      // Gemini explicit cache — the one with real create() setup cost.
      if (!this.ownEndpointSelected() && this.client && this.isGeminiModel(this.currentModelId)) {
        await this.geminiPromptCache.getOrCreate(this.client, this.currentModelId, staticPrompt)
          .catch((_e: any): void => {});
        console.log('[LLMHelper] Prewarm: Gemini explicit cache primed');
        return;
      }

      // Automatic-prefix providers (Claude/OpenAI/Groq/DeepSeek) + Ollama:
      // fire a minimal request so the static prefix is written to the cache /
      // loaded into the model. Drain a single token then stop.
      const warm = async (gen: AsyncGenerator<string, void, unknown>) => {
        for await (const _ of gen) break; // first token confirms the prefill is cached
      };

      if (!this.ownEndpointSelected() && this.isClaudeModel(this.currentModelId) && this.claudeClient) {
        // max_tokens: 0 writes the cache at the system breakpoint and returns with
        // no output: no thinking or first token to wait for, no output billed.
        // Same system blocks, thinking and effort as streamWithClaude, so live
        // requests hit the entry this writes. (`model` above is currentModelId here.)
        await (async () => {
          this.assertOutboundScopes('claude', 'Hi');
          await this.rateLimiters.claude.acquire();
          await this.claudeClient!.messages.create({
            model,
            max_tokens: 0,
            ...(claudeThinkingParam(model) as { thinking?: { type: 'disabled' } }),
            ...claudeLowLatencyEffort(model),
            system: this.buildClaudeSystemBlocks(staticPrompt, model),
            messages: [{ role: 'user', content: 'Hi' }],
          } as any);
        })().catch(async (e: any): Promise<void> => {
          // If max_tokens: 0 is refused, warm the old way so pre-warming keeps working.
          console.warn(`[LLMHelper] Prewarm: max_tokens 0 failed (${e?.status ?? e?.message ?? e}); using a streamed warm`);
          await warm(this.streamWithClaude('Hi', staticPrompt) as any).catch((_e: any): void => {});
        });
      } else if (!this.ownEndpointSelected() && this.isOpenAiModel(this.currentModelId) && this.openaiClient) {
        await warm(this.streamWithOpenai('Hi', staticPrompt) as any).catch((_e: any): void => {});
      } else if (!this.ownEndpointSelected() && this.isGroqModel(this.currentModelId) && this.groqClient) {
        await warm(this.streamWithGroq('Hi', this.currentModelId, staticPrompt)).catch((_e: any): void => {});
      } else if (this.useOllama) {
        // Pin the model in RAM indefinitely BEFORE the warm call, so the warming
        // request itself carries keep_alive:-1 and the model stays resident for the
        // whole session — no cold-load tax on any later live turn. Released to "0"
        // (unload) when the user switches away from Ollama (see setModel /
        // switchToGemini / switchToCustom).
        this.ollamaKeepAlive = -1;
        await warm(this.streamWithOllama('Hi', undefined, staticPrompt) as any).catch((_e: any): void => {});
        console.log(`[LLMHelper] Prewarm: Ollama model ${this.ollamaModel} pinned in memory (keep_alive=-1)`);
      } else {
        // Natively / custom / curl — server-side caching, nothing to prime client-side.
        return;
      }
      console.log(`[LLMHelper] Prewarm: ${model} prefix primed`);
    } catch (err: any) {
      // Best-effort only — a failed warmup must never affect the session.
      console.warn('[LLMHelper] Prewarm skipped (non-fatal):', err?.message || err);
    }
  }

  public async chatWithGemini(message: string, imagePaths?: string[], context?: string, skipSystemPrompt: boolean = false, alternateGroqMessage?: string, routeOptions?: StreamRouteOptions, skipModeInjection?: boolean): Promise<string> {
    try {
      console.log(`[LLMHelper] chatWithGemini called`, { messageLength: message.length, imageCount: imagePaths?.length ?? 0, hasContext: Boolean(context) })

      // ============================================================
      let systemPromptOverride: string | undefined;
      // ============================================================
      // KNOWLEDGE MODE INTERCEPT
      // If knowledge mode is active, check for intro questions and
      // inject system prompt + relevant context
      // ============================================================
      // R6 (2026-08-12): read the grounding info ONCE — this block previously
      // called the getter three separate times — and derive both flags from it.
      const _chatGroundingInfo = (() => {
        try {
          const { ModesManager } = require('./services/ModesManager');
          return ModesManager.getInstance().getActiveModeDocumentGroundingInfo?.() ?? null;
        } catch { return null; }
      })();
      const documentGroundedCustomModeActive = _chatGroundingInfo?.documentGroundedCustomModeActive === true;
      // Enforcement = explicit strict contract, or a doc mode with real files.
      // The bare broad flag is true for every template-seeded mode and made
      // this path force doc grounding over an empty corpus (review R6).
      const docGroundedEnforcementActive = _chatGroundingInfo?.strictDocumentGroundedActive === true
        || (documentGroundedCustomModeActive && _chatGroundingInfo?.hasReferenceFiles === true);
      // Defect C (2026-08-01): log the EXPLICIT strictness flag — the broad
      // flag is true for every default non-interview mode via the template
      // seed, so this line falsely announced strictness on stock Team Meet
      // and Lecture sessions.
      if (_chatGroundingInfo?.strictDocumentGroundedActive === true) {
        console.log('[LLMHelper] Generic bypass disabled: strict document-grounded mode active', {
          genericBypassDisabledReason: 'strict_document_grounded_mode',
          retrievalRequired: true,
        });
      }
      // DOCUMENT-GROUNDED custom-mode manual chat: the generic knowledge intercept
      // is gated off for these modes, but the manual path still NEEDS the uploaded
      // reference files surfaced into the prompt — otherwise the model answers
      // "please upload your document" because it literally has no context. Pull the
      // grounded context block directly from the ModesManager's hybrid retriever
      // (same call the WTA live path uses) and fold it into the user-facing context.
      if (docGroundedEnforcementActive) {
        try {
          const { ModesManager } = require('./services/ModesManager');
          const groundingInfo = _chatGroundingInfo;
          const groundedContext = await ModesManager.getInstance()
            .buildRetrievedActiveModeContextBlockHybrid(message, undefined, undefined, undefined, true);
          if (groundedContext && groundedContext.trim()) {
            const tagged = groundingInfo
              ? `[Document-grounded mode: ${groundingInfo.modeName}]\n${groundedContext}`
              : groundedContext;
            context = context ? `${tagged}\n\n${context}` : tagged;
          }
        } catch (groundedErr: any) {
          console.warn('[LLMHelper] Document-grounded manual retrieval failed, proceeding without:', groundedErr.message);
        }
      }
      // R6: knowledge suppression reads the STRICT flag (Defect C doctrine —
      // same as the manual streaming path at ~5448 and the WTA engine). The
      // broad flag silently dropped resume/knowledge injection for every
      // template-seeded mode on this non-streaming path (follow-up-email flow).
      // PI gate (2026-09-30): the intercept injects the résumé/JD, so it runs
      // only in a mode that opts into Profile Intelligence. The follow-up email
      // reaches here with no route options and used to get the candidate
      // persona in any mode (and with no mode selected).
      if (this.knowledgeOrchestrator?.isKnowledgeMode() && _chatGroundingInfo?.strictDocumentGroundedActive !== true
        && this.isProfileIntelligenceAllowedForTurn(routeOptions?.pinnedModeId)) {
        try {
          // Feed only to the depth scorer — NOT feedInterviewerUtterance, which also routes to the
          // negotiation tracker and would misclassify the user's typed question as a recruiter utterance.
          // Recruiter utterances reach the tracker exclusively via the STT path in main.ts.
          this.knowledgeOrchestrator.feedForDepthScoring(message);

          const knowledgeResult: PromptAssemblyResult | null = await this.knowledgeOrchestrator.processQuestion(message);

          // Identity recall (intro/name questions) passes through regardless of mode
          // compatibility — factual retrieval, not persona injection, so mode gating is
          // inappropriate. Mirrors the same bypass in _streamChatInner.
          if (knowledgeResult?.isIntroQuestion && knowledgeResult?.introResponse) {
            const { isJitFinalAnswerEnforced } = require('./intelligence/intelligenceFlags');
            if (isJitFinalAnswerEnforced()) {
              // FULL-JIT LAW (mirror of the streaming site): demote the AOT intro
              // to a candidate_identity_fact EVIDENCE block and fall through to
              // provider generation instead of returning the AOT string verbatim.
              const identityFactBlock = `<candidate_identity_fact source="aot_precomputed_intro" trust="high">\n${knowledgeResult.introResponse}\n</candidate_identity_fact>\n<identity_fact_use_rule>The candidate_identity_fact above is grounded recall about the user. Use it to write a natural, first-person answer to the exact question — do not quote it verbatim, do not add facts not present in it.</identity_fact_use_rule>`;
              context = context ? `${identityFactBlock}\n\n${context}` : identityFactBlock;
              console.log('[LLMHelper] Knowledge mode: AOT intro demoted to evidence (full-JIT); provider will generate');
            } else {
              console.log('[LLMHelper] Knowledge mode: returning intro response (mode-gate bypassed for identity recall)');
              return knowledgeResult.introResponse;
            }
          }

          // Issue #272: gate ALL other premium-intercept side-effects (coaching,
          // prompt/context injection) by active mode. The depth scorer above stays
          // unconditional so it keeps getting signal. When the gate blocks, fall
          // through so the call proceeds as a normal LLM request with no injection.
          //
          // EXCEPTION — factual recall: when the user asks about THEMSELVES
          // (name, projects, skills, experience, education), the result is
          // direct factual recall, not the premium persona/coaching layer the
          // gate is meant to suppress in technical-interview/team-meet/lecture
          // modes. Applying it is always correct — otherwise the candidate
          // context is dropped and the base assistant answers in third person
          // ("I don't have access to your resume"). Mirrors the intro-response
          // bypass above. Coaching/negotiation still requires the mode gate.
          const knowledgeInterceptAllowed = knowledgeResult
            && (this.isPremiumKnowledgeInterceptAllowed() || knowledgeResult.factualRecall === true);
          if (knowledgeResult && knowledgeInterceptAllowed) {
            // Live negotiation coaching short-circuit — bypass second LLM call.
            // Coaching payload travels on the dedicated handler channel, NOT
            // through the chat() return value. We return an empty string so
            // the caller emits no normal answer.
            if (knowledgeResult.liveNegotiationResponse) {
              this.negotiationCoachingHandler?.(knowledgeResult.liveNegotiationResponse);
              return '';
            }
            // Inject knowledge system prompt — prepend CORE_IDENTITY + the
            // EXECUTION_CONTRACT so the <security>/creator/universal-behavior
            // rules AND the global NUMBERS DISCIPLINE / anti-fabrication rules
            // survive. The override REPLACES HARD_SYSTEM_PROMPT, which otherwise
            // carries those rules — without re-adding EXECUTION_CONTRACT here a
            // confident persona could induce invented metrics on the candidate
            // path (the lone remaining defense would be the in-engine block).
            // The persona block carries the voice instruction and stays dominant
            // by recency. Keep both LLMHelper override sites identical.
            if (knowledgeResult.systemPromptInjection) {
              // The diagram contract the caller put on the prompt being replaced
              // is carried over (see carriedDiagramContract): the turn block that
              // goes with it is still in the context. Appended on its own line:
              // the assignment below is matched literally by a source test.
              const carriedContract = carriedDiagramContract(systemPromptOverride);
              systemPromptOverride = `${CORE_IDENTITY}\n${EXECUTION_CONTRACT}\n\n${knowledgeResult.systemPromptInjection}`;
              if (carriedContract) systemPromptOverride += carriedContract;
            }
            // Inject knowledge context
            if (knowledgeResult.contextBlock) {
              context = context
                ? `${knowledgeResult.contextBlock}\n\n${context}`
                : knowledgeResult.contextBlock;
            }
          }
        } catch (knowledgeError: any) {
          console.warn('[LLMHelper] Knowledge mode processing failed, falling back to normal:', knowledgeError.message);
        }
      }

      // ============================================================
// ACTIVE MODE INJECTION (mirror of the streaming-path block in
// _streamChatInner, lines 4155-4290). Without this, the non-streaming
// chatWithGemini path silently drops the active custom mode's voice,
// retrieved product/material context, and pinned instructions for any
// custom mode (sales/lecture/etc.) — same shape as the document-grounded
// bug, on the sibling code path.
// Fix #1, code-reviewer audit 2026-07-04.
// ============================================================
let modesMgrForInjection: {
  getActiveModeDocumentGroundingInfo?: () => ActiveModeDocumentGroundingInfo;
  getActiveModeSystemPromptSuffix: () => string;
  buildRetrievedActiveModeContextBlock: (...args: any[]) => string;
  buildRetrievedActiveModeContextBlockHybrid?: (...args: any[]) => Promise<string>;
  getActiveModePinnedInstructions?: (...args: any[]) => string;
} | null = null;
let activeModeGroundingInfo: ActiveModeDocumentGroundingInfo | null = null;
try {
  // Typed require: without it getInstance() is `any`, the assignment below cannot
  // narrow `| null` away, and the read would need `?.` on the object — which
  // WhatToAnswerSnapshotWiring.test.mjs asserts against (it matches the plain-dot
  // spelling). `?? null` normalises the optional-call's `undefined` to the declared
  // `| null` sentinel; every downstream read uses `?.`, so both behave identically.
  const { ModesManager } = require('./services/ModesManager') as typeof import('./services/ModesManager');
  modesMgrForInjection = ModesManager.getInstance();
  activeModeGroundingInfo = modesMgrForInjection.getActiveModeDocumentGroundingInfo?.() ?? null;
} catch { /* non-fatal */ }
const isActiveCustomMode = activeModeGroundingInfo?.isCustom === true;
// R6 (2026-08-12): files-aware — the bare broad flag forced doc grounding
// for fileless template-seeded modes (review finding; same class as WTA).
const forceDocumentGrounding = activeModeGroundingInfo?.strictDocumentGroundedActive === true
  || (activeModeGroundingInfo?.documentGroundedCustomModeActive === true
    && activeModeGroundingInfo?.hasReferenceFiles === true);
// Prompt System v2 (flag promptSystemV2): default the base prompt to the
// composed v2 'answer' prompt when the caller passed no override, and record
// whether the base is v2-composed so the legacy MODE_* template suffix is not
// appended on top of it (the v2 prompt already carries the mode contract).
// Flag OFF → false, and everything below is byte-for-byte legacy.
let v2BasePromptActive = false;
try {
  const { isPromptSystemV2Enabled, resolveV2SystemPrompt, isV2ComposedPrompt, v2TierForPromptTier } = require('./llm/promptSystemV2');
  if (isPromptSystemV2Enabled() && !skipSystemPrompt) {
    if (!systemPromptOverride) {
      systemPromptOverride = resolveV2SystemPrompt({
            action: 'answer',
            tier: v2TierForPromptTier(this.getPromptTier()),
            // Universal coding contract: attach when the routed answer type is
            // coding-shaped, regardless of the active mode (2026-08-02). The
            // contract SHAPE, an explicit user format request, and a code
            // template already present in the message ride along from the one
            // shared resolver (.audit/coding-template-audit-2026-08-18.md).
            ...(() => {
              try {
                const { resolveCodingPromptSignals, isImageCodingAsk, screenPromotedCodingSignals } = require('./llm/codingPromptSignals') as typeof import('./llm/codingPromptSignals');
                const resolved = resolveCodingPromptSignals({ answerType: routeOptions?.answerType, question: message });
                // Attached-screenshot promotion (2026-08-19 channel audit): a
                // message with an image whose text only points at it ("solve
                // this", or nothing) is about the image; without this, a
                // screenshotted coding problem sent through the legacy chat
                // transport answered in prose. The contract's applicability
                // boundary skips non-coding screenshots.
                if (!resolved.codingTask
                    && (imagePaths?.length ?? 0) > 0
                    && isImageCodingAsk(message)) {
                  // The screenshot grounds the problem; the words decide the shape.
                  return screenPromotedCodingSignals(message);
                }
                return resolved;
              } catch { return { codingTask: false }; }
            })(),
            // Universal diagram contract, same principle (2026-10-01): a caller
            // that passed no system prompt still gets the diagram shape for a
            // design question. This transport has no session, so it never
            // sees a design on the table — fresh design asks only.
            diagram: (() => {
              try {
                const { selfComposedDiagramSignals } = require('./llm/diagramPromptSignals') as typeof import('./llm/diagramPromptSignals');
                // A caller with a session has already decided, design on the table included.
                if (routeOptions && routeOptions.diagramSignals !== undefined) return routeOptions.diagramSignals as ReturnType<typeof selfComposedDiagramSignals>;
                return selfComposedDiagramSignals(message, routeOptions?.answerType, (imagePaths?.length ?? 0) > 0);
              } catch { return null; }
            })(),
          }) ?? systemPromptOverride;
    }
    v2BasePromptActive = isV2ComposedPrompt(systemPromptOverride);
  }
} catch { /* non-fatal: legacy prompt selection */ }
const isModeScopedAnswer = routeOptions?.answerType === 'sales_answer'
  || routeOptions?.answerType === 'product_candidate_mix_answer'
  || routeOptions?.answerType === 'lecture_answer';
// Legacy callers (no routeOptions, no skipModeInjection arg) preserve original
// "no mode shaping" behavior; opt-in callers (routeOptions for a mode-scoped
// answer, OR an active custom mode, OR explicit skipModeInjection:false) get the
// full mode-suffix + context-block + pinned-instructions injection.
const shouldSkipModeInjection = skipModeInjection === true || (
  !routeOptions && !isActiveCustomMode && !forceDocumentGrounding
);

if (!shouldSkipModeInjection) {
  try {
    const modesMgr = modesMgrForInjection || require('./services/ModesManager').ModesManager.getInstance();
    let modeContextBlock = '';
    let usedRerankPath = false;
    // Doc-grounded modes: use the hybrid retriever (the same call wired into
    // the manual-streaming fix) so the uploaded reference files actually
    // reach the model. Other modes fall back to the existing sync lexical
    // retriever for byte-for-byte legacy behavior.
    // SOURCE-AWARE RETRIEVAL HINTS (2026-07-06): for a doc-grounded turn,
    // expand the query with GENERIC concept synonyms ("phases"→objectives/
    // milestones/stages, "system"→architecture/pipeline) so the lexical/hybrid
    // retriever matches sections that use different words than the question.
    // This only broadens recall WITHIN the uploaded reference files — it never
    // injects answer text and carries no document-specific terms. Non-doc modes
    // pass the raw query byte-for-byte (legacy behavior preserved).
    let docRetrievalQuery = message;
    if (forceDocumentGrounding) {
      try {
        const { expandQueryWithHints } = require('./llm/documentGroundedPrompt');
        docRetrievalQuery = expandQueryWithHints(message);
      } catch { docRetrievalQuery = message; }
    }
    // Phase 2 (semantic-retrieval repair, 2026-08-13): eligibility + argument
    // mapping unified with streamChat via modeHybridEligibility. Two fixes over
    // the previous inline call: (1) eligibility now includes the ragLocalRerank
    // rollout flag (prod behavior unchanged — the flag defaults OFF there);
    // (2) retrievalOptions.forceDocumentGrounding is finally threaded, so the
    // wrapper's doc-grounded hybrid branch (fine chunking + identity-block
    // merge) actually fires here — the old 5-arg call left retrievalOptions
    // undefined and silently ran the generic path.
    //
    // BUDGET: doc-grounded keeps budgetMs: null — this site is not on the
    // streaming deadline and the answer depends on the documents the user
    // uploaded. The RERANK-ONLY path, newly reachable here since eligibility
    // widened to include the ragLocalRerank flag, is an optional quality boost
    // and must not be able to block a manual answer on a cold embedder +
    // cross-encoder load, so it gets a generous ceiling instead of no race at
    // all. See the module doc for the race-budget asymmetry with streamChat.
    {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { shouldUseHybridRetrieval, runHybridModeRetrieval, MANUAL_HYBRID_RERANK_BUDGET_MS } = require('./llm/modeHybridEligibility');
      if (shouldUseHybridRetrieval({ forceDocumentGrounding })) {
        try {
          const { block } = await runHybridModeRetrieval(modesMgr, {
            query: docRetrievalQuery,
            context,
            answerType: modeAnswerType(routeOptions),
            forceDocumentGrounding,
            pinnedModeId: routeOptions?.pinnedModeId ?? undefined,
            followUpReferentHint: routeOptions?.followUpReferentHint,
            budgetMs: forceDocumentGrounding ? null : MANUAL_HYBRID_RERANK_BUDGET_MS,
          });
          if (block && block.trim()) {
            modeContextBlock = block;
            usedRerankPath = true;
          }
        } catch (groundedErr: any) {
          console.warn('[LLMHelper.chatWithGemini] Doc-grounded hybrid retrieval failed, using sync lexical:', groundedErr?.message);
        }
      }
    }
    if (!usedRerankPath) {
      modeContextBlock = modesMgr.buildRetrievedActiveModeContextBlock(
        docRetrievalQuery, context, forceDocumentGrounding ? undefined : 1800, modeAnswerType(routeOptions), true, undefined, { forceDocumentGrounding },
      );
    }
    const modePromptSuffix = modesMgr.getActiveModeSystemPromptSuffix();
    const pinnedInstructions: string = modesMgr.getActiveModePinnedInstructions?.(modeAnswerType(routeOptions)) || '';

    // See the streaming path: never stack the legacy mode template onto a
    // v2-composed base — the v2 prompt already carries the mode contract.
    if (modePromptSuffix && !v2BasePromptActive) {
      const baseForMode = systemPromptOverride || HARD_SYSTEM_PROMPT;
      systemPromptOverride = `${baseForMode}\n\n## ACTIVE MODE\n${modePromptSuffix}`;
    }
    if (pinnedInstructions) {
      const baseForPin = systemPromptOverride || HARD_SYSTEM_PROMPT;
      // ONE renderer for every carrier (2026-09-20): the copy that lived here told
      // the model, for every BUILT-IN mode, that the user's prompt was "never
      // overriding the rules above" — i.e. subordinate to the very defaults it
      // was written to change. See renderUserInstructionSystemLayer.
      const pinnedLayer = renderUserInstructionSystemLayer(pinnedInstructions, { isCustomMode: isActiveCustomMode });
      if (pinnedLayer) systemPromptOverride = `${baseForPin}\n\n${pinnedLayer}`;
    }

    if (modeContextBlock) {
      const existingLen = context?.length ?? 0;
      const COMBINED_CTX_CAP = 60_000;
      if (existingLen + modeContextBlock.length > COMBINED_CTX_CAP) {
        const available = Math.max(0, COMBINED_CTX_CAP - existingLen);
        const trimmed = available > 0 ? modeContextBlock.slice(0, available) + '\n[...mode context truncated]' : '';
        if (trimmed) context = context ? `${trimmed}\n\n${context}` : trimmed;
      } else {
        context = context ? `${modeContextBlock}\n\n${context}` : modeContextBlock;
      }
    }
  } catch (_modeErr: any) {
    console.warn('[LLMHelper.chatWithGemini] ModesManager injection failed (non-fatal):', _modeErr?.message);
  }
}

// `let`, not `const`: the screen-understanding gate below can drop the images
// (screenshots scope denied with no local vision model), and everything
// downstream keys off this flag.
let isMultimodal = !!(imagePaths?.length);

      // Helper to build combined prompts for Groq/Gemini
      const buildMessage = (systemPrompt: string) => {
        if (skipSystemPrompt) {
          return context
            ? `CONTEXT:\n${context}\n\nUSER QUESTION:\n${message}`
            : message;
        }
        return context
          ? `${systemPrompt}\n\nCONTEXT:\n${context}\n\nUSER QUESTION:\n${message}`
          : `${systemPrompt}\n\n${message}`;
      };

      // For OpenAI/Claude: separate system prompt + user message
      const userContent = context
        ? `CONTEXT:\n${context}\n\nUSER QUESTION:\n${message}`
        : message;
      const finalGeminiPrompt = this.injectLanguageInstruction(systemPromptOverride || HARD_SYSTEM_PROMPT);
      const finalGroqPrompt = alternateGroqMessage || this.injectLanguageInstruction(systemPromptOverride || GROQ_SYSTEM_PROMPT);

      const combinedMessages = {
        gemini: buildMessage(finalGeminiPrompt),
        groq: buildMessage(finalGroqPrompt),
      };
      const contextScopes = context ? ['transcript' as ProviderDataScope, ...this.inferContextScopes(context)] : [];
      const embeddedMessageScopes = this.inferEmbeddedMessageScopes(message);
      const outboundScopes = this.scopesForPayload(message, imagePaths, [...contextScopes, ...embeddedMessageScopes]);
      const scopePolicy = this.getProviderScopePolicy();
      const deniedOutboundScopes = this.getDeniedOutboundScopes(message, imagePaths, [...contextScopes, ...embeddedMessageScopes]);
      // Screen-understanding mode, resolved BEFORE cloudImagePaths is derived
      // from imagePaths (see the same block in _streamChatInner for the full
      // rationale). Non-streaming twin of that gate.
      {
        const { decision: vd, localAvailable } =
          await this.resolveOutboundVisionDecision(imagePaths, !deniedOutboundScopes.includes('screenshots'));
        if (vd.action === 'block') return vd.message ?? PRIVATE_VISION_NO_LOCAL_MESSAGE;
        if (vd.action === 'local_only') {
          if (localAvailable) return await this.callOllama(combinedMessages.gemini, imagePaths, undefined);
          if (vd.whenLocalUnavailable === 'block') return vd.message ?? PRIVATE_VISION_NO_LOCAL_MESSAGE;
          imagePaths = undefined;
          isMultimodal = false;
        }
      }
      const shouldOmitContext = deniedOutboundScopes.some(scope => scope === 'transcript' || scope === 'reference_files' || scope === 'profile_history' || scope === 'post_call_summary');
      const cloudContext = shouldOmitContext ? undefined : context;
      const cloudMessage = this.stripDeniedScopedBlocksFromMessage(message, deniedOutboundScopes);
      const buildCloudMessage = (systemPrompt: string) => {
        if (skipSystemPrompt) {
          return cloudContext
            ? `CONTEXT:\n${cloudContext}\n\nUSER QUESTION:\n${cloudMessage}`
            : cloudMessage;
        }
        return cloudContext
          ? `${systemPrompt}\n\nCONTEXT:\n${cloudContext}\n\nUSER QUESTION:\n${cloudMessage}`
          : `${systemPrompt}\n\n${cloudMessage}`;
      };
      const cloudUserContent = cloudContext
        ? `CONTEXT:\n${cloudContext}\n\nUSER QUESTION:\n${cloudMessage}`
        : cloudMessage;
      const cloudCombinedMessages = {
        gemini: buildCloudMessage(finalGeminiPrompt),
        groq: buildCloudMessage(finalGroqPrompt),
      };
      const cloudImagePaths = deniedOutboundScopes.includes('screenshots') ? undefined : imagePaths;
      const cloudIsMultimodal = Boolean(cloudImagePaths?.length);
      const ollamaAvailable = this.useOllama && await this.ensureOllamaModelSelected(deniedOutboundScopes.includes('screenshots') || Boolean(imagePaths?.length));
      if (deniedOutboundScopes.length > 0) {
        for (const scope of deniedOutboundScopes) {
          this.logScopeFallback(scope, ollamaAvailable ? 'routing' : 'omitting');
        }
        if (ollamaAvailable) {
          return await this.callOllama(combinedMessages.gemini, imagePaths, undefined);
        }
      }

      // System prompts for OpenAI/Claude/Codex CLI (skipped if skipSystemPrompt)
      const openaiSystemPrompt = skipSystemPrompt ? undefined : this.injectLanguageInstruction(systemPromptOverride || OPENAI_SYSTEM_PROMPT);
      const claudeSystemPrompt = skipSystemPrompt ? undefined : this.injectLanguageInstruction(systemPromptOverride || CLAUDE_SYSTEM_PROMPT);

      if (!this.useOllama && !this.customProvider && !this.activeCurlProvider && this.isAntigravityModel(this.currentModelId)) {
        let text = '';
        for await (const chunk of this.streamWithAntigravity(cloudUserContent, openaiSystemPrompt, cloudImagePaths)) text += chunk;
        return text;
      }

      // FAST RESPONSE MODE ON THE BACKGROUND MODEL — non-streaming twin of the
      // block in _streamChatInner; see there for the gate.
      let fastPickFailed = false;
      if (!isMultimodal && !this.useOllama) {
        const fastCtl = new AbortController();
        const fastPick = this.openFastModelStream(cloudUserContent, systemPromptOverride, finalGeminiPrompt, fastCtl.signal, skipSystemPrompt);
        if (fastPick) {
          console.log(`[LLMHelper] ⚡️ Fast Response Mode: answering on ${fastPick.auto ? 'the Auto fast tier' : 'the Background Model'} (${fastPick.modelId})`);
          let failure: unknown;
          try {
            let text = '';
            for await (const chunk of this.guardFastPick(fastPick, fastCtl)) text += chunk;
            if (text.trim()) return text;
            console.warn('[LLMHelper] Background Model fast answer was empty, falling back');
          } catch (e: any) {
            failure = e;
            console.warn('[LLMHelper] Background Model fast answer failed, falling back:', e?.message);
          }
          this.noteFastPickFailure(fastPick, failure);
          fastPickFailed = true;
        }
      }

      // GROQ FAST TEXT OVERRIDE (Text-Only) — gated on picked model so Gemini/Claude/OpenAI
      // selections aren't silently routed to Groq. See streamChat() for matching gate.
      // !this.isCodexCliModel(this.currentModelId) prevents fast-mode from
      // overriding an EXPLICITLY-PICKED codex-cli:<model> (which used to call
      // getSelectedCodexCliModel(true) → fastModel → 0 tokens → fallback).
      // Fixes issue #315.
      // Fallback only, as in _streamChatInner.
      const fastModeAppliesNS = fastPickFailed && this.groqFastTextMode && !isMultimodal && (
        this.isCodexAvailable() ||
        this.isGroqModel(this.currentModelId) ||
        this.currentModelId === 'natively'
      ) && !this.isCodexCliModel(this.currentModelId) && !this.activeIsSelfHosted();
      if (fastModeAppliesNS && this.isCodexAvailable()) {
        console.log(`[LLMHelper] ⚡️ Fast Mode fallback: routing to Codex CLI...`);
        try {
          return await this.generateWithCodexCli(cloudUserContent, openaiSystemPrompt, true);
        } catch (e: any) {
          console.warn("[LLMHelper] Fast Mode fallback on Codex CLI failed, trying the next:", e.message);
        }
      }

      if (fastModeAppliesNS && this.groqClient && !this._groqLocalDisabled) {
        console.log(`[LLMHelper] ⚡️ Fast Mode fallback: routing to Groq...`);
        try {
          // intentional: Fast Text Mode always uses baseline GROQ_MODEL for speed — do not thread currentModelId
          // CACHE: pass system separately so Groq prefix-cache hits across turns.
          return await this.generateWithGroq(cloudUserContent, GROQ_MODEL, skipSystemPrompt ? undefined : finalGroqPrompt);
        } catch (e: any) {
          console.warn("[LLMHelper] Fast Mode fallback on Groq failed, falling back to standard routing:", e.message);
          if (typeof e?.message === 'string' && /401|invalid[_\s-]api[_\s-]key/i.test(e.message)) {
            this._groqLocalDisabled = true;
            console.warn("[LLMHelper] Local Groq key rejected (401) — disabling local Groq for the rest of this session.");
          }
          // Fall through to standard routing
        }
      }

      if (ollamaAvailable) {
        return await this.callOllama(combinedMessages.gemini, imagePaths, undefined);
      }

      if (this.isCodexCliModel(this.currentModelId) && this.isCodexAvailable()) {
        return await this.generateWithCodexCli(cloudUserContent, openaiSystemPrompt, false, cloudImagePaths);
      }

      // `custom` is the family id the Providers panel's "Disable custom
      // providers (keeps them saved)" toggle writes. Without this term a
      // rate-limited primary cascaded straight onto the user's own endpoint
      // after they switched custom providers off.
      const customProvidersOff = this.isProviderDisabled('custom');

      if (this.activeCurlProvider && !customProvidersOff) {
        return await this.chatWithCurl(cloudUserContent, skipSystemPrompt ? undefined : this.injectLanguageInstruction(systemPromptOverride || CUSTOM_SYSTEM_PROMPT), cloudImagePaths?.[0]);
      }

      if (this.customProvider && !customProvidersOff) {
        console.log(`[LLMHelper] Using Custom Provider: ${this.customProvider.name}`);
        // For non-streaming call — use rich CUSTOM prompts since custom providers can be cloud models.
        // Honor systemPromptOverride (set by the active-mode injection block above) so
        // custom modes (sales/lecture/doc-grounded) actually shape the answer; fall back
        // to CUSTOM_SYSTEM_PROMPT for legacy callers. Without this, the non-streaming
        // path silently drops the mode shaping that the streaming path applies via
        // finalSystemPrompt — the asymmetry that let the bug-class fix #1 ship incomplete.
        const customSystemPrompt = skipSystemPrompt
          ? ""
          : this.injectLanguageInstruction(systemPromptOverride || CUSTOM_SYSTEM_PROMPT);
        const response = await this.executeCustomProvider(
          this.customProvider.curlCommand,
          cloudCombinedMessages.gemini,
          customSystemPrompt,
          message,
          shouldOmitContext ? "" : context || "",
          cloudImagePaths?.[0],
          this.customProvider.responsePath
        );
        return this.processResponse(response);
      }

      // --- Direct Routing based on Selected Model ---
      // Not behind an Ollama / custom / cURL pick: setModel leaves currentModelId
      // alone for those, so it names a model the user moved away from. They get
      // here only when that pick could not answer (Ollama not running, custom
      // providers switched off); the fallback list below answers instead.
      if (!this.ownEndpointSelected()) {
        // A Claude reply that ended with no answer (a refusal, or thinking that used every token) throws with
        // claudeStopReason. These direct routes have no fallback of their own: without this the error reached the
        // catch below and the user read "I encountered an error: Claude (…) ended with stop_reason refusal… Please
        // try again." (review 2026-12-13). Such a reply falls through to the fallback chain instead.
        const unlessClaudeStopped = async (call: () => Promise<string>): Promise<string | undefined> => {
          try {
            return await call();
          } catch (e: any) {
            if (!e?.claudeStopReason) throw e;
            console.warn(`[LLMHelper] ${e.message}; trying the fallback chain`);
            return undefined;
          }
        };
        if (this.currentModelId === 'natively') {
          const { CredentialsManager } = require('./services/CredentialsManager');
          const nativelyKey = CredentialsManager.getInstance().getNativelyApiKey();
          if (nativelyKey) {
            try {
              return await this.generateWithNatively(cloudUserContent, openaiSystemPrompt, cloudImagePaths, { timeoutMs: NATIVELY_LONG_TEXT_TIMEOUT_MS });
            } catch (err: any) {
              console.warn('[LLMHelper] Natively API failed in chatWithGemini, falling back to Gemini:', err.message);
              // Fall through to smart dynamic fallback below
            }
          }
          // No key or call failed — fall through to default routing
        }
        // OpenCode resolves its protocol internally, so this is ONE branch and
        // not four. It must stay above the vendor branches: its ids are the
        // vendors' own and every one below would claim them.
        if (this.isOpencodeModel(this.currentModelId) && this.hasOpencodeCredential()) {
          // Built like openaiSystemPrompt/claudeSystemPrompt above, but from the
          // family that serves THIS model, as the streaming path does.
          const opencodeSystemPrompt = skipSystemPrompt
            ? undefined
            : this.injectLanguageInstruction(systemPromptOverride || this.opencodeDefaultSystemPrompt(this.currentModelId));
          return await this.generateWithOpencode(cloudUserContent, opencodeSystemPrompt, cloudIsMultimodal ? cloudImagePaths : undefined);
        }
        if (this.isOpenAiModel(this.currentModelId) && this.openaiClient) {
          return await this.generateWithOpenai(cloudUserContent, openaiSystemPrompt, cloudImagePaths);
        }
        if (this.isClaudeModel(this.currentModelId) && this.claudeClient) {
          const answered = await unlessClaudeStopped(() => this.generateWithClaude(cloudUserContent, claudeSystemPrompt, cloudImagePaths));
          if (answered !== undefined) return answered;
        }
        if (this.isDeepseekModel(this.currentModelId) && this.deepseekClient) {
          // DeepSeek is text-only; ignore image attachments here and let the
          // fallback below pick a vision-capable provider if imagePaths are needed.
          if (!cloudIsMultimodal) {
            return await this.generateWithDeepseek(cloudUserContent, openaiSystemPrompt);
          }
        }
        if (this.isLiteLLMModel(this.currentModelId) && this.litellmClient) {
          // LiteLLM fronts arbitrary providers; the proxy decides vision support,
          // so pass images through when present and let the upstream model handle it.
          return await this.generateWithLiteLLM(cloudUserContent, openaiSystemPrompt, cloudIsMultimodal ? cloudImagePaths : undefined);
        }
        if (this.isNvidiaNimModel(this.currentModelId) && this.nvidiaNimClient) {
          return await this.generateWithNvidiaNim(cloudUserContent, openaiSystemPrompt, cloudIsMultimodal ? cloudImagePaths : undefined);
        }
        if (this.isNinerouterModel(this.currentModelId) && this.ninerouterClient) {
          // Images forwarded only when the catalogue agrees this model reads
          // them; otherwise the turn still runs, as text, rather than failing.
          const sendImages = cloudIsMultimodal && this.ninerouterModelSupportsVision(this.currentModelId);
          return await this.generateWithNinerouter(cloudUserContent, openaiSystemPrompt, sendImages ? cloudImagePaths : undefined);
        }
        // Before the Groq/OpenAI branches below — see isOpenRouterModel.
        if (this.isOpenRouterModel(this.currentModelId) && this.openrouterClient) {
          return await this.generateWithOpenRouter(cloudUserContent, openaiSystemPrompt, cloudIsMultimodal ? cloudImagePaths : undefined);
        }
        // Before the Groq/OpenAI branches below, and before the Claude branch
        // above reachable through isClaudeModel — see isFluxionModel.
        if (this.isFluxionModel(this.currentModelId) && this.hasFluxionCredential()) {
          const answered = await unlessClaudeStopped(() => this.generateWithFluxion(cloudUserContent, openaiSystemPrompt, cloudIsMultimodal ? cloudImagePaths : undefined));
          if (answered !== undefined) return answered;
        }
        // Same position and reason as Fluxion: above the Groq branch and every
        // vendor branch that could otherwise see the bare id. Images only to a
        // model that reads them — DeepSeek and gpt-6-astra answer as text.
        if (this.isAgentRouterModel(this.currentModelId) && this.hasAgentRouterCredential()) {
          const sendImages = cloudIsMultimodal && this.agentRouterModelSupportsVision(this.currentModelId);
          // Model family, not protocol — see agentRouterDefaultSystemPrompt.
          const arSystem = isAgentRouterClaudeWireModel(agentRouterWireModel(this.currentModelId)) ? claudeSystemPrompt : openaiSystemPrompt;
          const answered = await unlessClaudeStopped(() => this.generateWithAgentRouter(cloudUserContent, arSystem, sendImages ? cloudImagePaths : undefined));
          if (answered !== undefined) return answered;
        }
        if (this.isGroqModel(this.currentModelId) && this.groqClient) {
          if (cloudIsMultimodal && cloudImagePaths) {
            return await this.generateWithGroqMultimodal(cloudUserContent, cloudImagePaths, openaiSystemPrompt);
          }
          // CACHE: pass system separately so Groq prefix-cache hits across turns.
          return await this.generateWithGroq(cloudUserContent, this.currentModelId, skipSystemPrompt ? undefined : finalGroqPrompt);
        }
      }

      // Fallback (Gemini) - logic handled below by SMART DYNAMIC FALLBACK list

      // ============================================================
      // SMART DYNAMIC FALLBACK (Non-Streaming)
      // Multimodal: Gemini Flash → OpenAI → Claude → Gemini Pro (Groq excluded)
      // Text-only:  Gemini Flash → Gemini Pro → Groq → OpenAI → Claude
      // OpenAI/Claude use proper system+user message separation
      // ============================================================
      type ProviderAttempt = { name: string; execute: () => Promise<string> };
      const providers: ProviderAttempt[] = [];

      // Get auto-discovered text model IDs from ModelVersionManager
      const textOpenAI = this.modelVersionManager.getTextTieredModels(TextModelFamily.OPENAI).tier1;
      const textGeminiFlash = this.modelVersionManager.getTextTieredModels(TextModelFamily.GEMINI_FLASH).tier1;
      const textGeminiPro = this.modelVersionManager.getTextTieredModels(TextModelFamily.GEMINI_PRO).tier1;
      const textClaude = this.modelVersionManager.getTextTieredModels(TextModelFamily.CLAUDE).tier1;
      const textGroq = this.modelVersionManager.getTextTieredModels(TextModelFamily.GROQ).tier1;

      const routedProviders = routeWithScopeFallback({
        capability: 'chat',
        multimodal: cloudIsMultimodal,
        availability: {
          hasNatively: this.hasNatively(),
          hasGroq: Boolean(this.groqClient),
          groqDisabled: this._groqLocalDisabled,
          hasCodex: this.isCodexAvailable(),
          hasGemini: Boolean(this.client),
          hasOpenAI: Boolean(this.openaiClient),
          hasClaude: Boolean(this.claudeClient),
          hasDeepseek: Boolean(this.deepseekClient),
          hasOllama: ollamaAvailable,
        },
        models: {
          groq: textGroq,
          codex: this.codexCliConfig.model,
          geminiFlash: textGeminiFlash,
          geminiPro: textGeminiPro,
          openai: textOpenAI,
          claude: textClaude,
          deepseek: this.isDeepseekModel(this.cloudSelectionId()) ? this.cloudSelectionId() : DEEPSEEK_MODEL,
          ollama: this.ollamaModel,
        },
        dataScopes: outboundScopes,
        scopePolicy,
        // Live, per-turn. The client getters above already null out a disabled
        // provider, so this is what makes the ATTEMPT REASON honest ('disabled'
        // rather than 'missing_api_key') instead of the provider silently
        // vanishing from the cascade.
        disabledProviders: this.getDisabledProviderFamilies(),
      });

      for (const routedProvider of routedProviders) {
        if (routedProvider.status !== 'available') continue;
        switch (routedProvider.provider) {
          case 'natively':
            providers.push({ name: routedProvider.name, execute: () => this.generateWithNatively(cloudUserContent, openaiSystemPrompt, cloudIsMultimodal ? cloudImagePaths : undefined, { timeoutMs: NATIVELY_LONG_TEXT_TIMEOUT_MS }) });
            break;
          case 'groq':
            if (cloudIsMultimodal) {
              providers.push({ name: `Groq (${GROQ_VISION_MODEL})`, execute: () => this.generateWithGroqMultimodal(cloudUserContent, cloudImagePaths!, openaiSystemPrompt) });
            } else {
              // CACHE: pass system separately so Groq prefix-cache hits across turns.
              providers.push({ name: routedProvider.name, execute: () => this.generateWithGroq(cloudUserContent, routedProvider.model || textGroq, skipSystemPrompt ? undefined : finalGroqPrompt) });
            }
            break;
          case 'codex':
            providers.push({ name: routedProvider.name, execute: () => this.generateWithCodexCli(cloudUserContent, openaiSystemPrompt, false, cloudIsMultimodal ? cloudImagePaths : undefined) });
            break;
          case 'gemini_flash':
            providers.push({ name: routedProvider.name, execute: () => this.tryGenerateResponse(cloudCombinedMessages.gemini, cloudIsMultimodal ? cloudImagePaths : undefined, routedProvider.model || textGeminiFlash) });
            break;
          case 'gemini_pro':
            providers.push({ name: routedProvider.name, execute: () => this.tryGenerateResponse(cloudCombinedMessages.gemini, cloudIsMultimodal ? cloudImagePaths : undefined, routedProvider.model || textGeminiPro) });
            break;
          case 'openai':
            providers.push({ name: routedProvider.name, execute: () => this.generateWithOpenai(cloudUserContent, openaiSystemPrompt, cloudIsMultimodal ? cloudImagePaths : undefined, routedProvider.model || textOpenAI) });
            break;
          case 'claude':
            providers.push({ name: routedProvider.name, execute: () => this.generateWithClaude(cloudUserContent, claudeSystemPrompt, cloudIsMultimodal ? cloudImagePaths : undefined, routedProvider.model || textClaude) });
            break;
          case 'deepseek':
            // DeepSeek is text-only; the router already excludes it from multimodal,
            // but this guard makes the omission explicit and safe to refactor.
            if (!cloudIsMultimodal) {
              providers.push({ name: routedProvider.name, execute: () => this.generateWithDeepseek(cloudUserContent, openaiSystemPrompt, routedProvider.model || DEEPSEEK_MODEL) });
            }
            break;
          case 'ollama':
            providers.push({ name: routedProvider.name, execute: () => this.callOllama(combinedMessages.gemini, imagePaths, undefined) });
            break;
        }
      }

      if (providers.length === 0) {
        if (cloudIsMultimodal && this.deepseekClient) {
          return "DeepSeek is configured for text-only requests. Add a vision-capable provider like Gemini, OpenAI, Claude, Groq, or Natively to analyze images.";
        }
        return this.noProviderAvailableMessage();
      }

      // ============================================================
      // RELENTLESS RETRY: Try all providers, then retry entire chain
      // with exponential backoff. Max 2 full rotations.
      // ============================================================
      const MAX_FULL_ROTATIONS = 3;

      for (let rotation = 0; rotation < MAX_FULL_ROTATIONS; rotation++) {
        if (rotation > 0) {
          const backoffMs = 1000 * rotation;
          console.log(`[LLMHelper] 🔄 Non-streaming rotation ${rotation + 1}/${MAX_FULL_ROTATIONS} after ${backoffMs}ms backoff...`);
          await this.delay(backoffMs);
        }

        for (const provider of providers) {
          try {
            console.log(`[LLMHelper] ${rotation === 0 ? '🚀' : '🔁'} Attempting ${provider.name}...`);
            const rawResponse = await provider.execute();
            if (rawResponse && rawResponse.trim().length > 0) {
              console.log(`[LLMHelper] ✅ ${provider.name} succeeded`);
              return this.processResponse(rawResponse);
            }
            console.warn(`[LLMHelper] ⚠️ ${provider.name} returned empty response`);
          } catch (error: any) {
            console.warn(`[LLMHelper] ⚠️ ${provider.name} failed: ${error.message}`);
          }
        }
      }

      // All exhausted
      console.error("[LLMHelper] ❌ All non-streaming providers exhausted");
      return "I apologize, but I couldn't generate a response. Please try again.";

    } catch (error: any) {
      console.error("[LLMHelper] Critical Error in chatWithGemini:", error);

      // A privacy refusal is NOT a transient failure. Before this, a scope- or
      // vision-blocked turn fell through to the generic branch below and told
      // the user "I encountered an error: Provider codex blocked by data scope
      // policy: transcript. Please try again." — developer text, plus advice
      // that cannot work, since retrying does not change a settings choice.
      // Matched on `.name`, never `instanceof`: these classes are inlined per
      // esbuild entry bundle, so identity is unreliable across bundles.
      const privacyMessage = this.describePrivacyRefusal(error);
      if (privacyMessage) return privacyMessage;

      // Safety net for a stop the direct routes did not catch: plain words, never the internal message.
      if (error?.claudeStopReason === 'refusal') {
        return "The model declined to answer this one. Try rephrasing it, or switch to another model.";
      }
      if (error?.claudeStopReason) {
        return "The model ran out of room before it could answer. Please try again.";
      }
      if (error.message.includes("503") || error.message.includes("overloaded")) {
        return "The AI service is currently overloaded. Please try again in a moment.";
      }
      if (error.message.includes("API key")) {
        return "Authentication failed. Please check your API key in settings.";
      }
      return `I encountered an error: ${error.message || "Unknown error"}. Please try again.`;
    }
  }

  /**
   * Generate content using only reasoning-capable models.
   * Priority: OpenAI → Claude → Gemini Pro → Groq (last resort).
   * Used for structured JSON output tasks (resume/JD/company research).
   * NOTE: Does NOT mutate this.geminiModel — calls Gemini Pro directly to avoid race conditions.
   */
  /**
   * The Auto Answer judge's call (2026-08-24): deterministic and JSON-only.
   * generateContentStructured runs at temperature 0.4 for document extraction,
   * which made borderline judge verdicts flip live (meeting 680519c8: the
   * "have you heard of wordle?" candidate judged rhetorical ~1 run in 3; the
   * same prompt at temperature 0 + responseMimeType json is stable 3/3).
   * Gemini flash-lite → 3.7-flash directly; any failure falls back to the
   * generateContentStructured ladder so the judge still answers when Gemini
   * is down (the controller's deadline bounds the total wait either way).
   */
  /**
   * The user's chosen fast model, or null. Read PER CALL rather than cached so a
   * Settings change takes effect without restarting the helper.
   */
  private get fastModelId(): string | null {
    try {
      const { CredentialsManager } = require('./services/CredentialsManager');
      return CredentialsManager.getInstance().getFastModel();
    } catch { return null; }
  }

  /**
   * Which provider family will actually serve this fast-model id, or null when
   * NONE will.
   *
   * ONE resolver, used by callFastModel to dispatch AND by the renderer over IPC
   * to filter the picker, so the list the user is offered cannot drift from the
   * list the seam can run. A separate boolean beside callFastModel would drift
   * the first time a branch changed, and invisibly - which is how the gateway
   * egress bug got in.
   */
  private resolveFastModelFamily(modelId: string): Exclude<FastModelFamily, 'natively'> | null {
    if (!modelId) return null;
    // Codex (2026-09-26): the Background Model is where a Codex fast model is
    // picked now, and it may differ from the Codex default — the role the
    // Codex card's old "Fast Mode Model" had. No other predicate claims these ids.
    if (this.isCodexCliModel(modelId)) return 'codex';
    // Gateways are OpenAI-SHAPED but are NOT OpenAI. isOpenAiModel() self-excludes
    // Groq and Fluxion but not these, and its final clause is `includes('openai')`
    // - so `openrouter/openai/gpt-5.6-terra` (a stock picker preset) would be
    // POSTed to api.openai.com on the user's OWN OpenAI key, carrying the judge
    // prompt's meeting turns, for a prefixed id OpenAI rejects. Supporting them
    // properly needs per-gateway clients plus routing-prefix stripping; until
    // then they resolve to no family rather than leak. MUST stay first.
    if (this.isOpenRouterModel(modelId)) return 'openrouter';
    if (this.isLiteLLMModel(modelId)) return 'litellm';
    if (this.isNvidiaNimModel(modelId)) return 'nvidia_nim';
    if (this.isNinerouterModel(modelId)) return 'ninerouter';
    if (this.isFluxionModel(modelId)) return 'fluxion';
    if (this.isAgentRouterModel(modelId)) return 'agentrouter';
    // OpenCode must be resolved before isOpenAiModel/isGeminiModel/isClaudeModel:
    // its ids are the vendors' own, so every one of those predicates would claim
    // a bare id — and here the consequence is a Background Model request sent to
    // api.openai.com on the user's own key with a prefixed id OpenAI rejects.
    if (this.isOpencodeModel(modelId)) return 'opencode';
    if (this.isOpenAiModel(modelId)) return 'openai';
    if (this.isGroqModel(modelId)) return 'groq';
    if (this.isGeminiModel(modelId)) return 'gemini';
    if (this.isDeepseekModel(modelId)) return 'deepseek';
    if (this.isClaudeModel(modelId)) return 'claude';
    return null;
  }

  /**
   * Can the fast path actually run this model id? The Settings picker filters
   * its options through this over IPC, so a user is never offered a model that
   * would save, display, and silently do nothing.
   */
  public canDispatchFastModel(modelId: string): boolean {
    return this.resolveFastModelFamily(modelId) !== null;
  }

  /**
   * Fast Response Mode's answer on the Background Model — or, on Auto, on
   * autoFastPick()'s fastest candidate — or null when neither can run right
   * now, in which case the Active Model answers. The original Codex → Groq →
   * Natively ladder runs only after a pick FAILED.
   *
   * Same family resolver as callFastModel, so the Settings picker, the judge
   * and this path agree on what is dispatchable. Each streamer takes the pick
   * as an explicit model id: this.currentModelId is never swapped, because Auto
   * Answer and manual chat run concurrently on this helper. System prompts
   * mirror each family's own answer rung below; `baseSystemPrompt` is the
   * universal one the calling path already built, which Gemini and Codex take.
   * The streamers keep their local-only and outbound-scope refusals, which fire
   * on the first next().
   */
  private openFastModelStream(
    userContent: string,
    systemPromptOverride: string | undefined,
    baseSystemPrompt: string | undefined,
    abortSignal?: AbortSignal,
    skipSystemPrompt = false,
    turn?: FastTurn | null,
  ): { modelId: string; family: FastModelFamily; auto: boolean; stream: AsyncGenerator<string, void, unknown> } | null {
    // The Background Model is a cloud provider. A turn carrying text from a
    // kept-on-device screenshot is answered by the Active Model, which is the
    // local one that turn was assembled for.
    if (hasOnDeviceScreenText(userContent)) return null;
    const pick = turn ? this.fastPickAtDispatch(turn) : this.fastPickForTextTurn();
    if (!pick) {
      if (this.groqFastTextMode && this.fastModelId) {
        console.log(`[LLMHelper] Fast Response Mode: Background Model not usable now (${this.fastModelId}) - the Active Model answers`);
      }
      return null;
    }
    const { modelId, family, auto } = pick;
    const system = (base: string) => (skipSystemPrompt ? undefined : this.injectLanguageInstruction(systemPromptOverride || base));
    const openaiShaped = system(OPENAI_SYSTEM_PROMPT);
    let stream: AsyncGenerator<string, void, unknown>;
    switch (family) {
      case 'openai': stream = this.streamWithOpenai(userContent, openaiShaped, modelId, abortSignal); break;
      case 'claude': stream = this.streamWithClaude(userContent, system(CLAUDE_SYSTEM_PROMPT), modelId, abortSignal); break;
      case 'deepseek': stream = this.streamWithDeepseek(userContent, openaiShaped, modelId, abortSignal); break;
      // strictModel: the user named this model, so a retired id must fail over
      // to the ladder rather than be silently swapped for another Groq one.
      case 'groq': stream = this.streamWithGroq(userContent, modelId, system(GROQ_SYSTEM_PROMPT), abortSignal, true); break;
      case 'gemini': stream = this.streamWithGeminiModel(userContent, modelId, undefined, skipSystemPrompt ? undefined : baseSystemPrompt, abortSignal); break;
      case 'codex': stream = this.streamWithCodexCli(userContent, skipSystemPrompt ? undefined : baseSystemPrompt, true, undefined, abortSignal, this.codexModelForFastPick(modelId)); break;
      // fast_mode rides on groqFastTextMode, which is on whenever this runs.
      case 'natively': stream = this.streamWithNatively(userContent, skipSystemPrompt ? undefined : baseSystemPrompt, undefined, abortSignal); break;
      case 'openrouter': stream = this.streamWithOpenRouter(userContent, openaiShaped, undefined, abortSignal, modelId); break;
      case 'litellm': stream = this.streamWithLiteLLM(userContent, openaiShaped, undefined, abortSignal, modelId); break;
      case 'nvidia_nim': stream = this.streamWithNvidiaNim(userContent, openaiShaped, undefined, abortSignal, modelId); break;
      case 'ninerouter': stream = this.streamWithNinerouter(userContent, openaiShaped, undefined, abortSignal, modelId); break;
      case 'fluxion': stream = this.streamWithFluxion(userContent, openaiShaped, undefined, abortSignal, modelId); break;
      case 'agentrouter': stream = this.streamWithAgentRouter(userContent, system(this.agentRouterDefaultSystemPrompt(modelId)), undefined, abortSignal, modelId); break;
      // Per protocol, like AgentRouter: a Messages or Gemini model gets the
      // prompt written for its family, not the OpenAI one.
      case 'opencode': stream = this.streamWithOpencode(userContent, system(this.opencodeDefaultSystemPrompt(modelId)), undefined, abortSignal, modelId); break;
    }
    return { modelId, family, auto, stream };
  }

  /** Is this Background Model family's client set up right now? */
  private fastFamilyReady(family: FastModelFamily): boolean {
    // A provider switched off in Settings never answers, picked or automatic.
    if (this.isProviderDisabled(family)) return false;
    switch (family) {
      case 'openai': return !!this.openaiClient;
      case 'claude': return !!this.claudeClient;
      case 'deepseek': return !!this.deepseekClient;
      case 'groq': return !!this.groqClient && !this._groqLocalDisabled;
      case 'gemini': return !!this.client;
      case 'codex': return this.isCodexAvailable();
      case 'natively': return this.hasNatively();
      case 'openrouter': return !!this.openrouterClient;
      case 'litellm': return !!this.litellmClient;
      case 'nvidia_nim': return !!this.nvidiaNimClient;
      case 'ninerouter': return !!this.ninerouterClient;
      case 'fluxion': return this.hasFluxionCredential();
      case 'agentrouter': return this.hasAgentRouterCredential();
      case 'opencode': return this.hasOpencodeCredential();
    }
  }

  /**
   * The Background Model Fast Response Mode will answer the next TEXT turn on,
   * or null: exactly the gate _streamChatInner / chatWithGemini apply before
   * openFastModelStream — fast mode on, not local-only, not a local Ollama
   * Active Model, not an Antigravity one (that branch answers above the fast
   * block), and a pick whose client is set up.
   *
   * The live deadline, the latency map and the performance profile are chosen
   * BEFORE dispatch, from whoever will answer. Reading the Active Model there
   * gave a gateway pick the shipped-provider deadline and filed the pick's
   * first-token times under the Active Model's endpoint. Image turns never take
   * the fast path (the vision chain answers them), so callers that know the
   * turn has images must not ask this.
   *
   * On a textTurn() view this is the turn's PINNED pick — the one its dispatch
   * will use — and null once the turn was answered by someone else (no pick
   * applied, or the pick failed and the fallback rescued it).
   */
  /**
   * The provider family Fast Response would answer a text turn with right now,
   * or null when it is off or the Active Model answers. Read-only: the Pro pack
   * rule asks it (services/packs/packProRule.ts).
   */
  public fastResponseFamilyNow(): string | null {
    try { return this.resolveFastPick()?.family ?? null; } catch { return null; }
  }

  private fastPickForTextTurn(): FastPick | null {
    const turn = this._fastTurn;
    if (!turn) return this.resolveFastPick();
    if (turn.answered === 'active' || turn.answered === 'rescued') return null;
    if (turn.pick === undefined) turn.pick = turn.owner.resolveFastPick();
    return turn.pick;
  }

  /** The turn record a textTurn() view reads; never set on the helper itself. */
  private _fastTurn?: FastTurn;
  private _fastTurns?: WeakMap<AbortSignal, FastTurn>;

  /**
   * This helper, seen from ONE answer: every route read (the deadline's
   * isUsingOllama / isUsingCodexCli / isUsingNativelyServerCascade /
   * isUsingUserEndpoint / observedAnswerLatency, performanceIdentity,
   * answeredIdentity, recordAnswerFirstToken, hasEngineLevelRetry) names the
   * model the answer is dispatched to, because the first read pins it and the
   * dispatch — _streamChatInner with the SAME signal — uses the pin. Callers
   * pass the exact signal they hand streamChat. A read-only view: it
   * resolves nothing itself (turn.owner does) and writes no helper state.
   */
  public textTurn(signal: AbortSignal | undefined | null): LLMHelper {
    if (!(signal instanceof AbortSignal)) return this;
    const view: LLMHelper = Object.create(this);
    view._fastTurn = this.fastTurnFor(signal);
    return view;
  }

  private fastTurnFor(signal: AbortSignal): FastTurn {
    const turns = (this._fastTurns ??= new WeakMap());
    let turn = turns.get(signal);
    if (!turn) {
      turn = { owner: this };
      turns.set(signal, turn);
    }
    return turn;
  }

  /**
   * The record the dispatch on this signal answers from, claimed by the FIRST
   * dispatch only; null for no signal or a later dispatch on the same one,
   * which resolves fresh and must not overwrite who answered the turn.
   */
  private claimFastTurn(signal: AbortSignal | undefined): FastTurn | null {
    if (!signal) return null;
    const turn = this.fastTurnFor(signal);
    if (turn.dispatched) return null;
    turn.dispatched = true;
    return turn;
  }

  /**
   * The pinned pick, at dispatch. Held through a cooldown another turn started
   * after the pin: this answer's deadline and profile identity were set for it,
   * and guardFastPick hands the fallback the rest of the budget if it really is
   * down. What it may not do is answer after the user switched it off, unticked
   * it or turned the mode off.
   */
  private fastPickAtDispatch(turn: FastTurn): FastPick | null {
    if (turn.pick === undefined) turn.pick = this.resolveFastPick();
    const pick = turn.pick;
    if (!pick || !this.fastPickGatesOpen()) return null;
    return this.fastFamilyReady(pick.family) && this.fastModelAllowed(pick.modelId, pick.family) ? pick : null;
  }

  /** Fast mode can take a text turn at all: on, not local-only, not a local Ollama or an Antigravity Active Model. */
  private fastPickGatesOpen(): boolean {
    if (!this.groqFastTextMode || this.isLocalOnlyMode || this.useOllama) return false;
    return !!(this.customProvider || this.activeCurlProvider) || !this.isAntigravityModel(this.currentModelId);
  }

  /**
   * performanceIdentity() for the model that ANSWERED this turn, with the
   * turn's real image state, or null when no one model did: the pick failed and
   * the fallback rescued it. The pick's failure is already on file
   * (noteFastPickFailure), and the rescue's first token includes the pick's
   * wait, so it measures neither. Off a textTurn() view this is
   * performanceIdentity(hasImages).
   */
  public answeredIdentity(hasImages: boolean = false): { identity: ReturnType<LLMHelper['performanceIdentity']>; hasImages: boolean } | null {
    const turn = this._fastTurn;
    if (turn?.answered === 'rescued') return null;
    const images = hasImages && !turn?.textOnly;
    return { identity: this.performanceIdentity(images), hasImages: images };
  }

  /** fastPickForTextTurn() resolved now, from settings and measurements. */
  private resolveFastPick(): FastPick | null {
    if (!this.fastPickGatesOpen()) return null;
    const modelId = this.fastModelId;
    if (!modelId) return this.autoFastPick();
    // The pick IS the Active Model: its own rung answers, with the failover the
    // fast path does not have.
    if (modelId === this.currentModelId) return null;
    const family = this.resolveFastModelFamily(modelId);
    if (!family || !this.fastCandidateUsable(modelId, family)) return null;
    return { modelId, family, auto: false };
  }

  /**
   * Fast Response Mode on Auto (no Background Model picked): the model to answer
   * a text turn on, or null.
   *  - null for an explicit Codex Active Model (issue #315: never overridden);
   *  - null when the Active Model is the user's own endpoint (activeIsSelfHosted):
   *    someone running LiteLLM or 9Router for privacy did not ask for their turns
   *    to go to another vendor. An explicit Background Model pick still applies;
   *  - otherwise the FASTEST connected candidate by this user's own measurements
   *    (autoFastOrder), skipping one in cooldown after a failure;
   *  - null when that candidate IS the Active Model: its own rung, with failover,
   *    answers exactly as it would with fast mode off.
   */
  private autoFastPick(): { modelId: string; family: FastModelFamily; auto: boolean } | null {
    if (this.isCodexCliModel(this.currentModelId) || this.activeIsSelfHosted()) return null;
    // A Pro pack with its AI on Natively API: Auto picks nothing, so the Active
    // Model (Natively API) answers (2026-12-08). Auto's fastest candidate is
    // often the user's own Groq, DeepSeek or Gemini key, and a pack's Pro holds
    // only while every answer runs on Natively API (packs/packProRule.ts): a
    // customer who turned Fast Response back on after buying a pack lost Pro
    // with no word why. An explicit Background Model pick still answers, and
    // the paywalls name it. With the Active Model on the user's own provider,
    // Pro is paused anyway, and Auto stays as it was rather than spend the
    // pack on fast turns.
    if (this.getCurrentModelId() === 'natively' && LLMHelper.packKeepsAutoFastOnNatively()) return null;
    // Readiness is checked lazily, best first — most turns stop at the first
    // candidate, so the Codex sign-in file is read only when Codex is reached.
    const best = this.autoFastOrder().find((c) => this.fastCandidateUsable(c.modelId, c.family));
    if (!best || best.modelId === this.currentModelId) return null;
    return { modelId: best.modelId, family: best.family, auto: true };
  }

  /**
   * "Is the stored licence a Pro pack's?", set once by ipcHandlers
   * (proAccess.licenceIsPack). Static because the helper is rebuilt on some
   * provider changes and the answer does not belong to one instance. Unset or
   * throwing: false, so Auto behaves as before.
   */
  private static autoFastPackCheck: (() => boolean) | null = null;
  public static setAutoFastPackCheck(check: (() => boolean) | null): void {
    LLMHelper.autoFastPackCheck = check;
  }
  private static packKeepsAutoFastOnNatively(): boolean {
    try { return LLMHelper.autoFastPackCheck?.() === true; } catch { return false; }
  }

  /** Can this pick or Auto candidate answer now: provider set up and switched
      on, model still ticked in its card, and not cooling down after a failure. */
  private fastCandidateUsable(modelId: string, family: FastModelFamily): boolean {
    return this.fastFamilyReady(family) && this.fastModelAllowed(modelId, family) && !this.inFastPickCooldown(modelId);
  }

  /**
   * The provider card's model list, applied to Fast Response: an un-ticked model
   * answers nothing, picked or automatic, exactly as the Background Model picker
   * then labels it "(not supported)". MIRRORS isModelAllowed()
   * (src/utils/modelUtils.ts) and modelAvailable() (ipcHandlers.ts): empty means
   * all, except for the opt-in gateways, where empty means none; the bare
   * `codex-cli` entry is checked as the Codex default it runs. Natively has no
   * model list. callFastModel (the Auto Answer judge) does not read it.
   */
  private fastModelAllowed(modelId: string, family: FastModelFamily): boolean {
    if (family === 'natively') return true;
    const listFamily = family === 'codex' ? 'codex-cli' : family;
    const id = modelId === 'codex-cli' ? `codex-cli:${this.codexCliConfig.model}` : modelId;
    let list: string[];
    try {
      const { CredentialsManager } = require('./services/CredentialsManager');
      list = CredentialsManager.getInstance().getCloudEnabledModels?.(listFamily) || [];
    } catch {
      return true;
    }
    const optIn = listFamily === 'litellm' || listFamily === 'openrouter' || listFamily === 'ninerouter';
    return optIn ? list.includes(id) : (list.length === 0 || list.includes(id));
  }

  /** The Active Model is an endpoint the user runs or points at themselves. */
  private activeIsSelfHosted(): boolean {
    return !!(this.customProvider || this.activeCurlProvider)
      || this.isLiteLLMModel(this.currentModelId) || this.isNinerouterModel(this.currentModelId);
  }

  /**
   * Auto's connected candidates, best first. Shipped order until this user's
   * own samples say otherwise (autoFastRanking has the rules); frozen for
   * AUTO_FAST_ORDER_TTL_MS. Any failure to read the evidence falls back to the
   * shipped order — the ranking can refine Auto, never break it.
   */
  private autoFastOrder(): Array<{ modelId: string; family: FastModelFamily }> {
    // EVERY tier is ranked, connected or not; readiness is checked at pick time
    // (autoFastPick), so it never has to be computed to hit this cache.
    const candidates = AUTO_FAST_TIERS.map((t) => ({
      family: t.family,
      // A Groq Active Model is the user's own Groq choice: the old ladder
      // answered on it, and it stands for Groq here too.
      modelId: t.family === 'groq' && this.isGroqModel(this.cloudSelectionId()) ? this.cloudSelectionId() : t.model,
    }));
    const key = candidates.map((c) => c.modelId).join('|');
    const now = Date.now();
    const cached = this._autoFastOrder;
    if (cached && cached.key === key && now - cached.at < AUTO_FAST_ORDER_TTL_MS) return cached.order;
    let order = candidates;
    try {
      const { getProviderPerformanceStore } = require('./llm/performance/ProviderPerformanceStore');
      const { getRuntimeSignals } = require('./llm/performance/runtimeSignals');
      const { isStale } = require('./llm/performance/types');
      const { autoFastEvidence, orderAutoFastCandidates } = require('./llm/performance/autoFastRanking');
      const store = getProviderPerformanceStore();
      const network = getRuntimeSignals().network().id;
      // THIS model on THIS network only. store.lookup() falls back to "any model
      // of this provider", and every non-Codex cloud model shares the provider id
      // 'gemini', so an unmeasured candidate would borrow another model's speed.
      // getExact also keeps failure-only rows, which lookup() hides.
      const exact = (providerId: string, modelId: string) => {
        const profile = store.getExact(providerId, modelId, network);
        return profile && !isStale(profile) ? profile : null;
      };
      // Filed under performanceIdentity()'s keys: 'codex-cli' for Codex (bare
      // and prefixed ids both occur), the coarse 'gemini' for every other cloud
      // model, Natively included.
      order = orderAutoFastCandidates(candidates.map((c) => ({
        ...c,
        evidence: autoFastEvidence(c.family === 'codex'
          ? [exact('codex-cli', 'codex-cli'), exact('codex-cli', `codex-cli:${this.codexCliConfig.model}`)]
          : [exact('gemini', c.modelId)]),
      }))).map(({ modelId, family }: { modelId: string; family: FastModelFamily }) => ({ modelId, family }));
    } catch (e: any) {
      console.warn('[LLMHelper] Fast Response Auto: measurements unreadable, using the shipped order:', e?.message);
    }
    this._autoFastOrder = { key, at: now, order };
    return order;
  }
  private _autoFastOrder?: { key: string; at: number; order: Array<{ modelId: string; family: FastModelFamily }> };

  private _fastPickCooldownUntil?: Map<string, number>;
  private inFastPickCooldown(modelId: string): boolean {
    const until = this._fastPickCooldownUntil?.get(modelId);
    return until !== undefined && Date.now() < until;
  }
  /** Never called for a user's cancel — only a real failure before any token. */
  private noteFastPickFailure(pick: { modelId: string; family: FastModelFamily }, error?: unknown): void {
    (this._fastPickCooldownUntil ??= new Map()).set(pick.modelId, Date.now() + FAST_PICK_COOLDOWN_MS);
    console.warn(`[LLMHelper] Fast Response Mode: ${pick.modelId} failed - stepping aside for ${FAST_PICK_COOLDOWN_MS / 1000}s`);
    // The turn is then answered by the fallback, and the caller files that as
    // a SUCCESS under the pick: its identity was fixed when the turn started.
    // Record the failure itself, or Auto's "unreliable goes last" could never
    // learn from a real one. An unclassifiable failure before any token still
    // counts as one, so it is filed as a server error, never as 'unknown'.
    // Not a used-up Natively allowance, refused by the server or held back
    // here: that is the account, not the provider. Filed as a failure it put
    // Natively last in Auto for weeks after an upgrade (the record lasts 30
    // days and only fresh successes outweigh it) (2026-12-16).
    if (this.isNativelyPlanLimitFailure(error)) return;
    try {
      const { isIntelligenceFlagEnabled } = require('./intelligence/intelligenceFlags');
      if (!isIntelligenceFlagEnabled('providerPerformanceProfile')) return;
      const { recordStreamObservation, classifyStreamError } = require('./llm/performance/recorder');
      // A stall is filed as a timeout (no errorClass); anything else as its class.
      const stalled = (error as any)?.name === 'FastPickFailure' && (error as any).kind === 'stall';
      const cls = stalled ? null : classifyStreamError(error);
      const errorClass = stalled ? undefined
        : cls === 'rate_limit' || cls === 'client_error' || cls === 'connection_failure' ? cls : 'server_error';
      recordStreamObservation(
        { ttftMs: null, totalMs: 0, interChunkGapsMs: [], chunkCount: 0, outputChars: 0, reason: stalled ? 'first_useful_timeout' : 'error',
          error: stalled ? undefined : error, firstUsefulBudgetMs: 0, interTokenStallMs: 0, speculative: false, stream: (async function* () { /* none */ })() },
        { providerId: this.fastPickProviderId(pick.family), modelId: pick.modelId, route: this.fastPickRoute(pick.family),
          inputTokens: 0, outputTokens: 0, hasImages: false, startedAt: Date.now(), coldStart: false, userCancelled: false, errorClass },
      );
    } catch { /* bookkeeping never breaks the fallback */ }
  }

  /** A failure that is a Natively plan or trial limit (llm/nativelyQuotaBlock.ts). */
  private isNativelyPlanLimitFailure(error: unknown): boolean {
    const e = error as { nativelyLimit?: unknown; message?: unknown; cause?: { message?: unknown } } | null | undefined;
    if (e && typeof e === 'object' && e.nativelyLimit && typeof e.nativelyLimit === 'object') return true;
    const msg = `${e?.message ?? ''} ${e?.cause?.message ?? ''}`;
    return /\bNatively API\b/i.test(msg) && LLMHelper.PLAN_LIMIT_RE.test(msg);
  }

  /** performanceIdentity()'s provider id for a fast pick — getCurrentProvider()'s coarse vocabulary. */
  private fastPickProviderId(family: FastModelFamily): string {
    return family === 'codex' ? 'codex-cli' : 'gemini';
  }

  private fastPickRoute(family: FastModelFamily): 'local' | 'server_cascade' | 'user_endpoint' | 'default_provider' {
    if (family === 'codex') return 'local';
    if (family === 'natively') return 'server_cascade';
    return FAST_PICK_USER_ENDPOINT_FAMILIES.has(family) ? 'user_endpoint' : 'default_provider';
  }

  /**
   * FAST_PICK_FIRST_TOKEN_SHARE of the pick's own route budget — the same
   * budget the caller's outer deadline is built from (answerLatencyKey() and
   * the route predicates follow the pick), so the guard always fires first and
   * leaves the fallback the rest. A gateway's budget adapts to its measured
   * first tokens; the guard adapts with it.
   */
  private fastPickFirstTokenBudgetMs(pick: { modelId: string; family: FastModelFamily }): number {
    const route = this.fastPickRoute(pick.family);
    const { totalHardTimeoutMs } = require('./llm/liveDeadlines');
    const full: number = totalHardTimeoutMs({
      isLocal: route === 'local', viaServerCascade: route === 'server_cascade', isUserEndpoint: route === 'user_endpoint',
      observedUserEndpointLatency: route === 'user_endpoint' ? this.observedLatencyFor(`model:${pick.modelId}`) : null,
    });
    return Math.round(full * FAST_PICK_FIRST_TOKEN_SHARE);
  }

  /**
   * The fast pick's stream, held to its own first-word budget. A pick that
   * stalls past it, or ends without a word, throws FastPickFailure, so the
   * caller's catch treats it like any failure before the first token: cool
   * down, record, fall back — all inside the turn. `ctl` is the pick's own
   * controller (the stream was opened on a signal linked to the turn's), so
   * abandoning it never aborts the turn.
   */
  private async *guardFastPick(
    pick: { modelId: string; family: FastModelFamily; stream: AsyncGenerator<string, void, unknown> },
    ctl: AbortController,
  ): AsyncGenerator<string, void, unknown> {
    const budgetMs = this.fastPickFirstTokenBudgetMs(pick);
    const it = pick.stream[Symbol.asyncIterator]();
    let spoke = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stalled = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new FastPickFailure('stall', `no first word within ${budgetMs}ms`)), budgetMs);
    });
    stalled.catch(() => { /* raced below; never unhandled */ });
    try {
      while (true) {
        const next = spoke ? await it.next() : await Promise.race([it.next(), stalled]);
        if (next.done) break;
        if (!spoke && typeof next.value === 'string' && next.value.trim()) {
          spoke = true;
          clearTimeout(timer);
        }
        yield next.value;
      }
    } catch (e: any) {
      if (e?.name === 'FastPickFailure') {
        ctl.abort();
        // Not awaited: a generator still parked in next() would hold it.
        it.return?.(undefined)?.catch?.(() => { /* already closing */ });
      }
      throw e;
    } finally {
      clearTimeout(timer);
    }
    if (!spoke) throw new FastPickFailure('empty', 'the fast answer was empty');
  }

  /**
   * One non-streaming call on the user's chosen FAST model.
   *
   * Returns null for every "not available" case — unset, no client, family
   * disabled, local-only, unrecognised id, provider failure, empty body — so the
   * caller falls through to its own ladder unchanged. ONLY an abort throws, so a
   * caller can tell a missing setting from a user cancellation; the judge needs
   * that distinction because its deadline and supersede must propagate rather
   * than quietly spend a ladder call.
   */
  /**
   * The model the Auto Answer judge runs on when the user's only LLM keys are
   * gateway keys (see generateJudgeVerdict). Null when the selected model is not
   * on a gateway, or the gateway's client is not configured.
   */
  private judgeGatewayModel(): string | null {
    const family = this.resolveFastModelFamily(this.currentModelId);
    if (family === 'openrouter') return this.openrouterClient ? OPENROUTER_JUDGE_MODEL : null;
    if (family === 'fluxion') return (this.fluxionOpenAIClient || this.fluxionAnthropicClient) ? this.currentModelId : null;
    // NOT the selected model: see AGENTROUTER_JUDGE_MODEL. The judge runs on
    // every candidate utterance, so it stays on the fastest model rather than
    // whatever slower one the user picked.
    if (family === 'agentrouter') return this.hasAgentRouterCredential() ? this.agentRouterAutoModel(AGENTROUTER_JUDGE_MODEL) : null;
    if (family === 'ninerouter') return this.ninerouterClient ? this.currentModelId : null;
    if (family === 'nvidia_nim') return this.nvidiaNimClient ? this.currentModelId : null;
    if (family === 'litellm') return this.litellmClient ? this.currentModelId : null;
    return null;
  }

  private async callFastModel(
    message: string,
    opts: { signal?: AbortSignal; timeoutMs?: number; json?: boolean; modelId?: string } = {},
  ): Promise<string | null> {
    // `modelId` dispatches a specific model through the same seam (the judge's
    // gateway rung); the default is the user's Fast Response pick.
    const modelId = opts.modelId ?? this.fastModelId;
    if (!modelId) return null;
    if (this.isLocalOnlyMode) return null;

    // A pick the seam cannot dispatch is a silent no-op forever, which is
    // indistinguishable from "unset" without this line.
    const notDispatchable = () => {
      console.log(`[LLMHelper] fast-model not dispatchable (${modelId}) - falling through to the ladder`);
      return null;
    };

    const family = this.resolveFastModelFamily(modelId);
    if (!family) return notDispatchable();
    // The user's own key behind this pick, when it is one (judgeDeadKeys). A
    // refused one is skipped like the judge's own rungs: this call has a short
    // deadline (1.8 s as the judge's first rung) that a dead key used up.
    const ownRung: JudgeKeyRung | null = (JUDGE_KEY_RUNGS as readonly string[]).includes(family) ? family as JudgeKeyRung : null;
    if (ownRung && !this.judgeKeyUsable(ownRung)) return null;

    // A caller with neither a signal nor a timeout would leave the request running
    // to the SDK default (10 min on OpenAI) long after its result is worthless.
    const budget = opts.timeoutMs ?? (opts.signal ? undefined : FAST_MODEL_DEFAULT_TIMEOUT_MS);
    const timer = budget
      ? AbortSignal.any([opts.signal, AbortSignal.timeout(budget)].filter(Boolean) as AbortSignal[])
      : opts.signal;

    const finish = (raw: string | null | undefined): string | null => {
      let text = stripLeadingReasoningBlock(raw || '').trim();
      // A model that ignores response_format returns ```json ... ``` and the
      // caller's JSON.parse fails silently - no verdict, no error, no log.
      // Observed live on OpenRouter 2026-09-24. We do send response_format, but
      // not every gateway model honours it.
      const fenced = text.match(/^```(?:[a-zA-Z]+)?\s*\n?([\s\S]*?)\n?```$/);
      if (fenced) text = fenced[1].trim();
      if (!text) return null;
      // Stable, greppable marker: this is how a user's debug log shows whether
      // their pick is actually being used, and which model answered.
      console.log(`[LLMHelper] fast-model answered (${modelId})`);
      return text;
    };

    try {
      // Codex speaks the Responses API through its own streaming transport, which
      // keeps its local-only, scope and vision boundaries; drain it. It cannot be
      // forced to JSON, so a fenced reply is unwrapped by finish() like any other.
      if (family === 'codex') {
        if (!this.isCodexAvailable()) return notDispatchable();
        if (budget !== undefined && budget < CODEX_FAST_MIN_BUDGET_MS) {
          console.log(`[LLMHelper] fast-model skipped (${modelId}): a ${budget}ms rung is shorter than Codex's first token - falling through to the ladder`);
          return null;
        }
        let text = '';
        for await (const chunk of this.streamWithCodexCli(message, undefined, true, undefined, timer, this.codexModelForFastPick(modelId))) text += chunk;
        return finish(text);
      }

      // AgentRouter drains its own STREAMING adapter instead of joining the
      // generic gateway map below, for three measured reasons that map cannot
      // honour: Claude ids go to /v1/messages, whose NON-streaming reply is
      // text/plain (the Anthropic SDK then returns a string and this read an
      // empty answer); the OpenAI-format stream carries `data: null` events;
      // and DeepSeek needs thinking disabled or its reasoning eats the 256-token
      // cap. The adapter returns quietly on abort, so the budget is checked
      // afterwards — a timed-out call must not hand back a partial verdict.
      if (family === 'agentrouter') {
        if (!this.hasAgentRouterCredential()) return notDispatchable();
        let text = '';
        for await (const piece of this.streamWithAgentRouter(message, undefined, undefined, timer, modelId, { maxTokens: 256, temperature: 0 })) text += piece;
        if (timer?.aborted) throw Object.assign(new Error(`AgentRouter fast call aborted (${modelId})`), { name: 'AbortError' });
        return finish(text);
      }

      // The gateways are OpenAI-SHAPED but each has its OWN wire-id rule, and
      // getting it wrong 404s: Fluxion strips to a bare id, OpenRouter keeps the
      // vendor segment underneath. Never a generic strip.
      const gateways: Record<string, { client: OpenAI | null; wire: string } | undefined> = {
        openrouter: { client: this.openrouterClient, wire: this.openrouterWireModel(modelId) },
        litellm:    { client: this.litellmClient,    wire: modelId.replace(/^litellm\//, '') },
        nvidia_nim: { client: this.nvidiaNimClient,  wire: modelId.replace(/^nvidia_nim\//, '') },
        ninerouter: { client: this.ninerouterClient, wire: this.ninerouterWireModel(modelId) },
        fluxion:    { client: this.fluxionOpenAIClient, wire: this.fluxionWireModel(modelId) },
      };
      const gw = gateways[family];
      if (gw) {
        // Fluxion speaks either protocol and exactly one client is ever non-null;
        // when the user's group is Anthropic the OpenAI client is null, so take
        // the Anthropic path rather than falling through to a wrong provider.
        if (family === 'fluxion' && !gw.client && this.fluxionAnthropicClient) {
          this.assertOutboundScopes('fluxion', message);
          await this.rateLimiters.fluxion?.acquire();
          const wire = this.fluxionWireModel(modelId);
          const res: any = await this.fluxionAnthropicClient.messages.create({
            model: wire, max_tokens: 256,
            // Opus 4.7+ and the Claude 5 families 400 on any temperature
            // (claudeAcceptsSamplingParams); other models on this group keep 0.
            ...(/^claude-/i.test(wire) && !claudeAcceptsSamplingParams(wire) ? {} : { temperature: 0 }),
            messages: [{ role: 'user', content: message }],
          }, { signal: timer, maxRetries: 0 });
          return finish((res?.content ?? []).map((c: any) => (c?.type === 'text' ? c.text : '')).join(''));
        }
        if (!gw.client) return notDispatchable();
        this.assertOutboundScopes(family, message);
        await this.rateLimiters[family]?.acquire();
        const res = await gw.client.chat.completions.create({
          model: gw.wire,
          messages: [{ role: 'user', content: message }],
          temperature: 0, max_tokens: 256,
          ...(opts.json ? { response_format: { type: 'json_object' as const } } : {}),
        }, { signal: timer, maxRetries: 0 });
        return finish(res.choices?.[0]?.message?.content);
      }

      if (family === 'openai' && this.openaiClient) {
        this.assertOutboundScopes('openai', message);
        await this.rateLimiters.openai?.acquire();
        const res = await this.openaiClient.chat.completions.create({
          model: modelId,
          messages: [{ role: 'user', content: message }],
          max_completion_tokens: 512,
          ...(opts.json ? { response_format: { type: 'json_object' as const } } : {}),
          ...openaiReasoningParam(modelId),
        }, { signal: timer, maxRetries: 0 });
        return finish(res.choices?.[0]?.message?.content);
      }
      if (family === 'groq' && this.groqClient && !this._groqLocalDisabled) {
        this.assertOutboundScopes('groq', message);
        await this.rateLimiters.groq?.acquire();
        const res = await this.createGroqCompletion(
          { model: modelId, messages: [{ role: 'user', content: message }], temperature: 0, max_tokens: 256, stream: false },
          { signal: timer, maxRetries: 0 },
        );
        return finish(res.choices?.[0]?.message?.content);
      }
      if (family === 'gemini' && this.client) {
        this.assertOutboundScopes('gemini', message);
        await this.rateLimiters.gemini?.acquire();
        // @ts-ignore - abortSignal is accepted by the SDK's request config
        const res = await this.client.models.generateContent({
          model: modelId,
          contents: [{ role: 'user', parts: [{ text: message }] }],
          config: {
            maxOutputTokens: 256, temperature: 0, abortSignal: timer,
            ...(opts.json ? { responseMimeType: 'application/json' } : {}),
          },
        });
        const parts = res.candidates?.[0]?.content?.parts ?? [];
        return finish(res.text ?? (Array.isArray(parts) ? parts : [parts]).map((pt: any) => pt?.text ?? '').join(''));
      }
      if (family === 'deepseek' && this.deepseekClient) {
        this.assertOutboundScopes('deepseek', message);
        await this.rateLimiters.deepseek?.acquire();
        const res = await this.deepseekClient.chat.completions.create({
          model: modelId,
          messages: [{ role: 'user', content: message }],
          temperature: 0, max_tokens: 256,
          ...(opts.json ? { response_format: { type: 'json_object' as const } } : {}),
          ...DEEPSEEK_NO_THINKING,
        }, { signal: timer, maxRetries: 0 });
        return finish(res.choices?.[0]?.message?.content);
      }
      if (family === 'claude' && this.claudeClient) {
        this.assertOutboundScopes('claude', message);
        await this.rateLimiters.claude?.acquire();
        // The user's Fast Response pick can be any Claude model. Sent with no
        // `thinking`, Sonnet 5 / Opus 5 and every 5.5 / Fable model think by
        // default, and thinking counts toward max_tokens, so 256 could be spent
        // before any text. Thinking off where the model allows it, low effort
        // where it doesn't, and room for that thinking.
        const thinking = claudeThinkingParam(modelId) as { thinking?: { type: 'disabled' } };
        const res: any = await this.claudeClient.messages.create({
          model: modelId, max_tokens: thinking.thinking ? 256 : 4096,
          // Not on models that reject sampling params — see claudeAcceptsSamplingParams.
          ...(claudeAcceptsSamplingParams(modelId) ? { temperature: 0 } : {}),
          ...thinking,
          ...claudeLowLatencyEffort(modelId),
          messages: [{ role: 'user', content: message }],
        }, { signal: timer, maxRetries: 0 });
        return finish((res?.content ?? []).map((c: any) => (c?.type === 'text' ? c.text : '')).join(''));
      }
      // Family resolved but its client is not configured right now (key removed
      // since the pick was saved). Fall through rather than guessing another.
      return notDispatchable();
    } catch (error) {
      if (opts.signal?.aborted) throw error;
      if (ownRung) this.noteJudgeKeyRefused(ownRung, error);
      return null;
    }
  }

  /**
   * The low-confidence QUERY REWRITE's model call (2026-09-20): exactly ONE rung,
   * aborted at its deadline. It first borrowed generateJudgeVerdict, and an
   * adversarial review read what that does without a Gemini key: it falls into
   * generateContentStructured — OpenAI, Claude, a Codex CLI subprocess, Ollama
   * with a 120 s timeout competing with the answer call, then the Natively
   * extraction route — for three rotations, on a call whose result is discarded
   * after 1.5 s. A rewrite is an optimisation: it uses the one fast provider the
   * user has, honours the outbound data-scope settings like every other call,
   * and returns '' when there is nothing suitable — never a ladder.
   */
  public async generateQueryRewrite(message: string, opts: { timeoutMs?: number; maxOutputTokens?: number } = {}): Promise<string> {
    const timeoutMs = opts.timeoutMs ?? 1500;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      if (this.isLocalOnlyMode) return '';
      // The user's chosen fast model first; the Gemini -> Groq -> Natively chain
      // below is the fallback. This method already had exactly this shape, so the
      // seam replaces a hand-rolled copy rather than adding a layer.
      const pickedFast = await this.callFastModel(message, { timeoutMs, signal: controller.signal, json: true });
      if (pickedFast) return pickedFast;
      if (this.client) {
        this.assertOutboundScopes('gemini', message);
        // @ts-ignore — abortSignal is accepted by the SDK's request config
        const res = await this.client.models.generateContent({
          model: GEMINI_FLASH_LITE_MODEL,
          contents: [{ role: 'user', parts: [{ text: message }] }],
          config: { maxOutputTokens: opts.maxOutputTokens ?? 96, temperature: 0, responseMimeType: 'application/json', abortSignal: controller.signal },
        });
        const parts = res.candidates?.[0]?.content?.parts ?? [];
        return res.text ?? (Array.isArray(parts) ? parts : [parts]).map((p: any) => p?.text ?? '').join('');
      }
      if (this.groqClient) return await this.generateWithGroq(message);
      const nativelyKey = this.nativelyKey || (() => {
        try { return require('./services/CredentialsManager').CredentialsManager.getInstance().getNativelyApiKey() || null; } catch { return null; }
      })();
      if (nativelyKey && !this.isProviderDisabled('natively')) return await this.generateWithNatively(message, undefined, undefined, { timeoutMs, signal: controller.signal });
      return '';
    } finally {
      clearTimeout(timer);
    }
  }

  /** Whether the judge may try this own-key rung (judgeDeadKeys). */
  private judgeKeyUsable(rung: JudgeKeyRung): boolean {
    const until = this.judgeDeadKeys?.get(rung);
    if (until === undefined) return true;
    if (Date.now() >= until) { this.judgeDeadKeys!.delete(rung); return true; }
    return false;
  }

  /** A judge rung failed: a key refused for good is skipped for JUDGE_DEAD_KEY_SKIP_MS. True when it was. */
  private noteJudgeKeyRefused(rung: JudgeKeyRung, err: unknown): boolean {
    if (!isPermanentKeyError(err)) return false;
    (this.judgeDeadKeys ??= new Map()).set(rung, Date.now() + JUDGE_DEAD_KEY_SKIP_MS);
    this.ownKeyRefusals = (this.ownKeyRefusals ?? 0) + 1;
    console.warn(`[LLMHelper] Auto Answer judge: the ${rung} key was refused (invalid or out of credit); skipping it for ${JUDGE_DEAD_KEY_SKIP_MS / 60_000} min`);
    this.reportOwnKeyRefused(rung, err);
    return true;
  }

  /** Tell main, once per key, that the provider refused it for good (isPermanentKeyError). */
  private reportOwnKeyRefused(provider: JudgeKeyRung, err: unknown): void {
    const reported = (this.ownKeyRefusalReported ??= new Set());
    if (reported.has(provider)) return;
    reported.add(provider);
    try { this.onOwnKeyRefused?.({ provider, reason: ownKeyRefusalReason(err) }); } catch { /* a notice never breaks a call */ }
  }

  /**
   * The Auto Answer judge's call. A small, FAST model — never the user's chat
   * model. Live telemetry (2026-09-22, OpenAI-only user on gpt-5.6-luna): the
   * judge fell through to generateContentStructured, whose OpenAI rung takes
   * the CURRENT model, so a yes/no classification ran on whatever chat model
   * was selected — 1.4 s median, 2.5 s p90 (the deadline), and 41 of 83 calls
   * superseded mid-flight and paid for nothing. The ladder here is an explicit
   * JUDGE model per provider: Gemini flash-lite (the tuned default, live-probed
   * 750-1200 ms) → Groq (~0.3 s TTFT, and previously NO judge rung at all, so a
   * Groq-only user got the "only a trailing '?' fires" regex fallback) →
   * OpenAI OPENAI_JUDGE_MODEL (measured: see the constant) → DeepSeek flash →
   * Claude's default model. Only when none of those is configured does it fall
   * back to the structured ladder. Every rung honours the outbound data-scope policy and its
   * provider's rate limiter like any other call, and `signal` aborts the rung
   * in flight when the interviewer keeps talking (the controller supersedes
   * the verdict anyway — the call was money and quota spent on nothing).
   */
  public async generateJudgeVerdict(message: string, opts: { signal?: AbortSignal } = {}): Promise<string> {
    const signal = opts.signal;
    const aborted = () => signal?.aborted === true;
    const abortError = () => Object.assign(new Error('judge aborted: superseded by newer speech'), { name: 'AbortError' });
    const userOnly = [{ role: 'user' as const, content: message }];

    // Rung 0: the user's chosen fast model, when they have set one. Everything
    // below is the measured per-provider ladder and remains the fallback, so an
    // unset or failing pick degrades to exactly the previous behaviour. An abort
    // here propagates rather than falling through — a superseded judge must not
    // spend a ladder call on a verdict the controller has already discarded.
    const refusalsBefore = this.ownKeyRefusals ?? 0;
    const picked = await this.callFastModel(message, { signal, json: true, timeoutMs: FAST_MODEL_JUDGE_RUNG_TIMEOUT_MS });
    if (picked) return picked;

    // Once an own key is refused on this call (the fast pick's included), a
    // Natively key goes next: trying the user's other own keys first spent the
    // 1.9 s deadline on the first question after a key died (live 2026-12-02:
    // 2.4 s). Without a Natively key the ladder carries on as before.
    let refusedHere = (this.ownKeyRefusals ?? 0) > refusalsBefore;
    // Natively switched off in Settings: there is no Natively rung to skip to,
    // so the user's other own keys stay in play.
    const ownKeyTurn = () => !(refusedHere && this.nativelyKey && !this.isProviderDisabled('natively'));
    const refused = (rung: JudgeKeyRung, e: unknown) => {
      const r = this.noteJudgeKeyRefused(rung, e);
      if (r) refusedHere = true;
      return r;
    };

    if (ownKeyTurn() && this.client && this.judgeKeyUsable('gemini')) {
      for (const modelId of [GEMINI_FLASH_LITE_MODEL, GEMINI_FLASH_MODEL]) {
        if (aborted()) throw abortError();
        try {
          this.assertOutboundScopes('gemini', message);
          await this.rateLimiters.gemini.acquire();
          // @ts-ignore — abortSignal is accepted by the SDK's request config
          const res = await this.client.models.generateContent({
            model: modelId,
            contents: [{ role: 'user', parts: [{ text: message }] }],
            config: { maxOutputTokens: 256, temperature: 0, responseMimeType: 'application/json', abortSignal: signal },
          });
          const parts = res.candidates?.[0]?.content?.parts ?? [];
          const text = res.text ?? (Array.isArray(parts) ? parts : [parts]).map((p: any) => p?.text ?? '').join('');
          if (text) return text;
        } catch (e) {
          if (aborted()) throw abortError();
          // The next Gemini model runs on the same key: a refused key fails it too.
          if (refused('gemini', e)) break;
        }
      }
    }
    if (ownKeyTurn() && this.groqClient && !this._groqLocalDisabled && !this.isLocalOnlyMode && this.judgeKeyUsable('groq')) {
      if (aborted()) throw abortError();
      try {
        this.assertOutboundScopes('groq', message);
        await this.rateLimiters.groq.acquire();
        // createGroqCompletion adds reasoning_effort:'none' for a thinking model
        // and ladders a retired id down to the production tier.
        const res = await this.createGroqCompletion(
          { model: GROQ_MODEL, messages: userOnly, temperature: 0, max_tokens: 256, stream: false },
          { signal, maxRetries: 0 },
        );
        const text = stripLeadingReasoningBlock(res.choices?.[0]?.message?.content || '');
        if (text) return text;
      } catch (e) { if (aborted()) throw abortError(); refused('groq', e); }
    }
    if (ownKeyTurn() && this.openaiClient && !this.isLocalOnlyMode && this.judgeKeyUsable('openai')) {
      if (aborted()) throw abortError();
      try {
        this.assertOutboundScopes('openai', message);
        await this.rateLimiters.openai.acquire();
        // OPENAI_NO_SAMPLING_PARAMS: gpt-5 / o-series 400 on temperature. The
        // JSON response_format and the lowest valid reasoning effort keep the
        // verdict deterministic enough and the first token fast.
        const res = await this.openaiClient.chat.completions.create({
          model: OPENAI_JUDGE_MODEL,
          messages: userOnly,
          max_completion_tokens: 512,
          response_format: { type: 'json_object' },
          ...openaiReasoningParam(OPENAI_JUDGE_MODEL),
        }, { signal, maxRetries: 0 });
        const text = res.choices?.[0]?.message?.content || '';
        if (text) return text;
      } catch (e) { if (aborted()) throw abortError(); refused('openai', e); }
    }
    if (ownKeyTurn() && this.deepseekClient && !this.isLocalOnlyMode && !this.deepseekPermanentlyDead && this.judgeKeyUsable('deepseek')) {
      if (aborted()) throw abortError();
      try {
        this.assertOutboundScopes('deepseek', message);
        await this.rateLimiters.deepseek.acquire();
        const res = await this.deepseekClient.chat.completions.create({
          model: DEEPSEEK_MODEL,
          messages: userOnly,
          temperature: 0,
          max_tokens: 256,
          response_format: { type: 'json_object' },
          // Without it the default reasoning pass runs first — and inside a
          // 256-token budget it can spend all of it, leaving empty content,
          // so the rung would silently fall through on exactly the calls
          // it exists to answer.
          ...DEEPSEEK_NO_THINKING,
        }, { signal, maxRetries: 0 });
        const text = stripLeadingReasoningBlock(res.choices?.[0]?.message?.content || '');
        if (text) return text;
      } catch (e) { if (aborted()) throw abortError(); refused('deepseek', e); }
    }
    if (ownKeyTurn() && this.claudeClient && !this.isLocalOnlyMode && this.judgeKeyUsable('claude')) {
      if (aborted()) throw abortError();
      try {
        this.assertOutboundScopes('claude', message);
        await this.rateLimiters.claude.acquire();
        const res: any = await this.claudeClient.messages.create({
          // The app's default Claude model, as the structured ladder used before.
          // A smaller tier is NOT substituted unmeasured: on OpenAI the small
          // tiers lost 3-7 of 19 real asks (see OPENAI_JUDGE_MODEL).
          model: CLAUDE_MODEL,
          max_tokens: 256,
          ...(claudeAcceptsSamplingParams(CLAUDE_MODEL) ? { temperature: 0 } : {}),
          messages: userOnly,
        }, { signal, maxRetries: 0 });
        const text = (res?.content ?? []).map((c: any) => (c?.type === 'text' ? c.text : '')).join('');
        if (text) return text;
      } catch (e) { if (aborted()) throw abortError(); refused('claude', e); }
    }
    if (aborted()) throw abortError();
    // Natively-only users have no small rung above, so without this their judge
    // reached /v1/chat via the structured ladder carrying the ACTIVE MODE's
    // system prompt - and in an interview mode the server routed a yes/no
    // verdict to gemini-3.8-flash, which is slower AND cannot take thinkingLevel
    // 'minimal' (it 400s and falls back to 'low', paying thinking overhead every
    // consult). `purpose:'decision'` pins gemini-3.1-flash-lite server-side.
    // Last model rung unless a gateway rung follows: then it may use most of
    // the controller's 2.5 s, as the gateway rung does. Measured 2026-09-27,
    // 80 live decision calls: 5% took over 1.8 s, most of them 1.87-1.97 s,
    // and 1 in 80 over 2.4 s. At 1.8 s each of those aborted, nothing beneath
    // could finish in the ~0.7 s left, and the engine fell back to the
    // heuristic verdict: 8 judge timeouts in ~110 consults across two runs.
    const judgeGateway = this.judgeGatewayModel();
    if (this.nativelyKey && !this.isProviderDisabled('natively')) {
      try {
        const text = await this.generateWithNatively(message, undefined, undefined, {
          purpose: 'decision', timeoutMs: judgeGateway ? FAST_MODEL_JUDGE_RUNG_TIMEOUT_MS : LAST_JUDGE_RUNG_TIMEOUT_MS, signal,
        });
        if (text) return text;
      } catch { if (aborted()) throw abortError(); }
    }
    if (aborted()) throw abortError();

    // Gateway-only users. OpenRouter, Fluxion, 9Router, NVIDIA NIM and LiteLLM
    // had no rung above AND none in the structured ladder below, so the judge
    // threw "No reasoning model available" on every candidate and Auto Answer
    // fell back to firing only when the transcript ended in '?' — "Tell me about
    // yourself." never fired (2026-09-27). OpenRouter gets the same small tier
    // Natively's decision route runs (flash-lite); the others have no known
    // small tier, so the model the user chose to answer with judges. No JSON
    // mode: measured on flash-lite, it moved the verdict itself (natively-api
    // decisionGenerationConfig); the parser finds the object in plain text.
    if (judgeGateway) {
      const viaGateway = await this.callFastModel(message, { signal, json: false, timeoutMs: LAST_JUDGE_RUNG_TIMEOUT_MS, modelId: judgeGateway });
      if (viaGateway) return viaGateway;
    }
    if (aborted()) throw abortError();

    // Nothing small is configured (Codex CLI / Ollama / custom): the structured
    // ladder still answers, bounded by the controller's deadline.
    // NOT preferFast: rung 0 already tried the fast model with the caller's signal.
    // Re-entering here would bill it a second time, milliseconds after it failed.
    // The signal goes with it: a superseded judge stops the ladder's rotations
    // and backoffs instead of walking them for a verdict nobody will read.
    return this.generateContentStructured(message, { signal });
  }

  public async generateContentStructured(
    message: string,
    // The Gemini block leads with flash-lite (fastest, cheapest) then 3.7-flash.
    // `preferFast` no longer changes ordering (flash-lite is already first); it is
    // retained for API compatibility with latency-critical callers (live coaching).
    //
    // STRUCTURED-EXTRACTION ROUTING (resume/JD/other document ingestion): the
    // Gemini chain here is intentionally flash-lite → 3.7-flash ONLY. A real
    // head-to-head on the actual extraction code showed flash-lite fully extracts
    // (18 nodes) fastest; 3.7-flash is the correct single fallback; Gemini Pro
    // gives NO quality gain at ~4× latency; MiniMax-M3 severely UNDER-extracts. So
    // Pro/MiniMax/Groq are deliberately excluded from this path. Own-provider keys
    // (OpenAI/Claude/own-Gemini) are still tried first when present; the Natively
    // fallback carries `purpose:'extraction'` so the server runs its own
    // flash-lite→3.7-flash-only loop (never MiniMax/Pro/Scout). The MAX_ROTATIONS
    // loop below gives the 3-cycle retry-then-fail behavior.
    //
    // `opts.signal` makes the ladder cancellable (the Auto Answer judge passes
    // its controller's). Only the Natively rung and the preferFast pick take it
    // mid-call; the others finish their in-flight request, then the ladder stops
    // instead of trying the next rung or rotation. An aborted call never resolves.
    //
    // `opts.dataScopes` (F-BND-04, 2026-11-13): the cloud data scopes the
    // MESSAGE carries. Premium generation (JIT intro, salary, coaching, company
    // research, résumé/JD extraction) declares `profile_history`; a denied scope
    // routes to the local model or the call fails — the message IS the profile,
    // so there is nothing to strip and still send.
    opts?: { preferFast?: boolean; signal?: AbortSignal; dataScopes?: ProviderDataScope[] },
  ): Promise<string> {
    const signal = opts?.signal;
    const aborted = () => signal?.aborted === true;
    const abortError = () => Object.assign(new Error('structured generation aborted: superseded or cancelled'), { name: 'AbortError' });
    if (aborted()) throw abortError();
    if (opts?.dataScopes?.length) {
      const deniedStructured = getDeniedDataScopes(opts.dataScopes, this.getProviderScopePolicy());
      if (deniedStructured.length > 0) {
        const ollamaAvailable = this.useOllama && await this.ensureOllamaModelSelected();
        for (const scope of deniedStructured) this.logScopeFallback(scope, ollamaAvailable ? 'routing' : 'omitting');
        if (ollamaAvailable) return this.processResponse(await this.callOllama(message));
        throw Object.assign(
          new Error(`Not sent: a privacy setting keeps this data off cloud providers (Settings > AI Providers > Privacy — cloud data scopes: ${scopeLabels(deniedStructured)}).`),
          { name: 'ProviderScopeDenied' },
        );
      }
    }

    type ProviderAttempt = { name: string; execute: () => Promise<string> };
    const providers: ProviderAttempt[] = [];
    // A breaker may skip a rung only if another rung exists to fall to. Evaluated
    // when the rung RUNS (the list is complete by then), not when it is pushed.
    const breakerKeyFor = (key: string): string | undefined => (providers.length > 1 ? key : undefined);
    const permanentFailureKeyFor = (name: string): string => {
      if (name.startsWith('Gemini')) return 'gemini';
      if (name.startsWith('OpenAI')) return 'openai';
      if (name.startsWith('Claude')) return 'claude';
      if (name.startsWith('Groq')) return 'groq';
      if (name.startsWith('Codex')) return 'codex';
      if (name.startsWith('Natively')) return 'natively';
      return name;
    };
    // `opts.preferFast` is the opt-in fast path: the user's chosen fast model is
    // tried BEFORE the ladder is built. It was previously a no-op behind `void
    // opts` — "retained for API compatibility" — so the flag promised something
    // it never delivered. The ladder below is unchanged and remains the fallback.
    if (opts?.preferFast) {
      const pickedFast = await this.callFastModel(message, { signal, json: true });
      if (pickedFast) return pickedFast;
    }
    if (aborted()) throw abortError();

    // Priority 1: OpenAI
    if (this.openaiClient) {
      // Breaker key (2026-09-20): the Gemini rungs below have always had one; this
      // rung did not. Measured on a live 45-role résumé ingest with a
      // rate-limited OpenAI key: 140 of 141 structured calls spent ~9.7 s in
      // 429 backoff HERE before Gemini answered in ~4.4 s — 1,334 s of a
      // 33-minute ingest, on a provider that never once succeeded. With the key,
      // two consecutive 429s open the breaker and the ladder skips this rung
      // for the cooldown. Scoped to the structured ladder: chat's handling of
      // the same client is unchanged.
      // …but ONLY when a later rung can take the call (review finding, reproduced):
      // with the key unconditionally set, a user whose ONLY provider is OpenAI
      // lost all structured generation for 60 s after two 429s — before, the
      // third attempt succeeded in 1.2 s. `breakerKeyFor` decides at call time,
      // once the ladder is known.
      providers.push({ name: `OpenAI (${OPENAI_MODEL})`, execute: () => this.generateWithOpenai(message, undefined, undefined, undefined, breakerKeyFor('structured:openai')) });
    }

    // Priority 2: Claude (now safe — generateWithClaude streams internally, so the SDK's
    // 10-minute pre-flight gate on large max_tokens is bypassed).
    if (this.claudeClient) {
      // Same breaker as the OpenAI rung above, for the same reason.
      providers.push({ name: `Claude (${CLAUDE_MODEL})`, execute: () => this.generateWithClaude(message, undefined, undefined, undefined, breakerKeyFor('structured:claude')) });
    }

    // Priority 3: Gemini cascade — flash-lite → 3.7-flash ONLY (cheapest/fastest
    // first). Each model is a distinct provider so the rotation falls through
    // lite → flash on failure, and each carries its OWN circuit key so a saturated
    // tier (repeated 429s) trips independently without burning the other's backoff.
    // Gemini PRO is intentionally EXCLUDED from structured extraction: benchmarked
    // on the real extraction code it gave no quality gain over flash-lite at ~4×
    // latency. MiniMax is likewise excluded (it under-extracts). This is the
    // flash-lite→3.7-flash extraction pattern.
    if (this.client) {
      const buildGeminiProvider = (modelId: string): ProviderAttempt => ({
        name: `Gemini (${modelId})`,
        execute: async () => {
          // Call the API directly with the target model instead of touching shared state.
          await this.rateLimiters.gemini.acquire();
          const response = await this.withRetry(async () => {
            // @ts-ignore
            const res = await this.client!.models.generateContent({
              model: modelId,
              contents: [{ role: 'user', parts: [{ text: message }] }],
              config: { maxOutputTokens: MAX_OUTPUT_TOKENS, temperature: 0.4 }
            });
            const candidate = res.candidates?.[0];
            if (!candidate) return '';
            if (res.text) return res.text;
            const parts = candidate.content?.parts ?? [];
            return (Array.isArray(parts) ? parts : [parts]).map((p: any) => p?.text ?? '').join('');
          }, 3, modelId);   // per-model circuitKey → trips after repeated 429s
          return response;
        }
      });
      providers.push(buildGeminiProvider(GEMINI_FLASH_LITE_MODEL));
      providers.push(buildGeminiProvider(GEMINI_FLASH_MODEL));
    }

    // Priority 5: Codex CLI (when enabled AND signed in).
    //
    // DELIBERATELY BELOW THE GEMINI CASCADE (2026-08-02). This block used to sit
    // at Priority 0, ahead of everything — which directly contradicted the
    // latency policy this same function documents above (Pro and MiniMax are
    // excluded from extraction *because* they are slow). Codex CLI is a
    // spawned-subprocess reasoning model: measured on a real profile ingest it
    // took 18-31s PER CALL, and one résumé+JD upload makes 6+ structured calls
    // (2 extractions, 2 STAR batches, salary, company research) — ~68s of
    // wall-clock the user experiences as "file uploading got slower", while
    // flash-lite does the same extraction in ~1-2s.
    //
    // It stays in the ladder (a signed-in user's own backend is a legitimate
    // fallback when every cloud key is dead) but it must never be the FIRST
    // thing a document ingest waits on. Codex ordering on OTHER surfaces
    // (routeWithScopeFallback, chat) is untouched.
    if (this.isCodexAvailable()) {
      providers.push({
        name: `Codex CLI (${this.codexCliConfig.model})`,
        execute: () => this.generateWithCodexCli(message),
      });
    }

    // Priority 6: Ollama (on-device fallback — last resort, no cloud dependency)
    if (this.useOllama && await this.ensureOllamaModelSelected()) {
      providers.push({
        name: `Ollama (${this.ollamaModel})`,
        execute: () => this.callOllama(message)
      });
    }

    // Priority 7: Custom / cURL providers (OpenRouter etc.) — skipped entirely
    // when the `custom` family is switched off in Settings > AI Providers.
    const customProvidersOff = this.isProviderDisabled('custom');
    if (this.customProvider && !customProvidersOff) {
      providers.push({
        name: `Custom Provider (${this.customProvider.name})`,
        execute: () => this.executeCustomProvider(
          this.customProvider!.curlCommand,
          message,
          '',
          message,
          '',
          undefined,
          this.customProvider!.responsePath
        )
      });
    } else if (this.activeCurlProvider && !customProvidersOff) {
      providers.push({
        name: `cURL Provider (${this.activeCurlProvider.name})`,
        execute: () => this.chatWithCurl(message)
      });
    }

    // Priority 8: Natively API — used when no other provider is available, or as final fallback
    const nativelyKeyForStructured = this.nativelyKey || (() => {
      try { return require('./services/CredentialsManager').CredentialsManager.getInstance().getNativelyApiKey() || null; } catch { return null; }
    })();
    // Switched off in Settings > AI Providers: no rung, even with a key.
    if (nativelyKeyForStructured && !this.isProviderDisabled('natively')) {
      providers.push({
        name: 'Natively API',
        // Structured extraction: tell the server this is an extraction request so
        // it runs its dedicated flash-lite→3.7-flash-only loop (3 cycles then
        // hard-fail) and NEVER falls through to MiniMax/Pro/Scout. Older servers
        // ignore the unknown field and route via their normal flash-first chain.
        execute: () => this.generateWithNatively(message, undefined, undefined, { purpose: 'extraction', signal })
      });
    }

    // Priority 9: DeepSeek (the user's own key), LAST (2026-10-09).
    //
    // The ladder had no DeepSeek rung, so a user whose only key is DeepSeek got
    // "No reasoning model available" on every structured call and Profile
    // Intelligence fell back to its rule-based résumé parser. Measured on the
    // evidence-rich benchmark, which runs exactly that configuration: the parser
    // paired a job title with the NEXT employer on the page and read wrapped
    // lines as jobs ("Senior Frontend Engineer at Ondaverde Health", "Software
    // Engineer II at ships."), and answers repeated it. The same two résumés
    // through this ladder's own extraction prompt on deepseek-flash, four runs
    // each: every employer, title and date right, 5 to 6 s per résumé, 3 s per
    // job posting; the same result with and without a temperature.
    //
    // Last on purpose: nobody who has a working rung today is moved to another
    // model (flash-lite stays the measured first choice, and a Natively key
    // still runs the server's extraction loop). This rung only catches what
    // used to fall through to the error below, or a ladder whose other rungs
    // all failed. 0.4 is the temperature the Gemini rungs extract at.
    if (this.deepseekClient && !this.deepseekPermanentlyDead) {
      providers.push({
        name: `DeepSeek (${DEEPSEEK_MODEL})`,
        execute: () => this.generateWithDeepseek(message, undefined, DEEPSEEK_MODEL, { temperature: 0.4 }),
      });
    }

    // Priority 10: AgentRouter (the user's own gateway key), LAST (2026-10-12).
    //
    // The same gap the DeepSeek rung closed, for the other key that can be a
    // user's only one: with AgentRouter alone the ladder was empty, every
    // structured call threw "No reasoning model available", and Profile
    // Intelligence read the résumé with its rule-based parser.
    //
    // The model is the gateway's automatic default (AGENTROUTER_DEFAULT_MODEL,
    // resolved against the fetched catalogue), NOT the selected one, for the
    // reason the Auto Answer judge gives: a profile upload makes six or more
    // structured calls, and a slow pick would make each of them slow. 0.4 as
    // the rungs above (ignored for GPT, which takes no temperature).
    //
    // Last on purpose, after DeepSeek: nobody with a working rung is moved.
    if (this.hasAgentRouterCredential()) {
      const arModel = this.agentRouterAutoModel(AGENTROUTER_DEFAULT_MODEL);
      providers.push({
        name: `AgentRouter (${agentRouterWireModel(arModel)})`,
        execute: () => this.generateWithAgentRouter(message, undefined, undefined, arModel, signal, { temperature: 0.4 }),
      });
    }

    // Priority 11: the selected model on its own provider, LAST (2026-12-07).
    //
    // The gap DeepSeek and AgentRouter closed, for every other key that can be
    // a user's only one: OpenRouter, NVIDIA NIM, LiteLLM, 9Router, Sidrune
    // (Fluxion), OpenCode and Groq had no rung, so a Pro user on one of them got
    // "No reasoning model available" on every Profile Intelligence call (résumé
    // and JD reading, Company Intel, negotiation, cover letter, Role Insight)
    // and only a Natively key made it work. Profile Intelligence is Pro, and Pro
    // runs on the user's own keys; Natively API is required only for a pack.
    //
    // The model is the one the user picked, as their answers use. Last on
    // purpose: nobody with a working rung above is moved to another model.
    const selectedRung = this.structuredSelectedModelRung(message, providers.map((p) => p.name));
    if (selectedRung) providers.push(selectedRung);

    if (providers.length === 0) {
      throw new Error('No reasoning model available. Add an AI provider key in Settings > AI Providers, or a custom provider.');
    }

    const MAX_ROTATIONS = 3;
    // Track the most recent failure reason per provider so the final thrown
    // error can tell users *why* every provider failed, not just that they
    // did. Verbose logs already capture per-attempt detail; this surfaces it
    // in the UI so users on the affected path (Profile Intelligence ingest
    // with Claude — see #185) get a real diagnosis instead of a dead end.
    const lastFailureByProvider = new Map<string, string>();
    const permanentlyDeadProviders = new Set<string>();
    for (let rotation = 0; rotation < MAX_ROTATIONS; rotation++) {
      if (aborted()) throw abortError();
      if (rotation > 0) {
        const backoffMs = 1000 * rotation;
        console.log(`[LLMHelper] 🔄 Structured generation rotation ${rotation + 1}/${MAX_ROTATIONS} after ${backoffMs}ms backoff...`);
        await this.delay(backoffMs);
        if (aborted()) throw abortError();
      }

      for (const provider of providers) {
        if (aborted()) throw abortError();
        const permanentFailureKey = permanentFailureKeyFor(provider.name);
        if (permanentlyDeadProviders.has(permanentFailureKey)) {
          continue;
        }
        try {
          console.log(`[LLMHelper] 🧠 Structured generation: trying ${provider.name}...`);
          const result = await provider.execute();
          if (aborted()) throw abortError();
          if (result && result.trim().length > 0) {
            console.log(`[LLMHelper] ✅ Structured generation succeeded with ${provider.name}`);
            return result;
          }
          console.warn(`[LLMHelper] ⚠️ ${provider.name} returned empty response`);
          lastFailureByProvider.set(provider.name, 'empty response');
        } catch (error: any) {
          if (aborted()) throw abortError();
          const reason = (error?.message ?? String(error)).toString().slice(0, 240);
          console.warn(`[LLMHelper] ⚠️ Structured generation: ${provider.name} failed: ${reason}`);
          lastFailureByProvider.set(provider.name, reason);
          if (isPermanentKeyError(error)) {
            permanentlyDeadProviders.add(permanentFailureKey);
            console.warn(`[LLMHelper] ${permanentFailureKey} marked unavailable for this structured-generation call after permanent auth/account failure.`);
          }
        }
      }
    }

    const summary = Array.from(lastFailureByProvider.entries())
      .map(([name, reason]) => `${name}: ${reason}`)
      .join(' | ');
    throw new Error(
      `All reasoning models failed for structured generation after ${MAX_ROTATIONS} attempts` +
      (summary ? ` — ${summary}` : '')
    );
  }

  /**
   * Non-streaming Groq generation.
   *
   * PREFIX CACHING: Groq auto-caches based on the leading bytes of the messages
   * array. Pass `systemPrompt` SEPARATELY (not concatenated into `userMessage`)
   * so the static system block becomes a stable cacheable prefix across turns.
   * Bundling system into user content (the previous behavior) breaks the cache
   * because the user content changes every turn.
   *
   * For backwards compatibility, this method still accepts a single bundled
   * string when `systemPrompt` is omitted — callers should migrate to the
   * two-arg form.
   */
  /**
   * Every Groq TEXT chat completion goes through here.
   *
   * LADDER: the default Groq id is PREVIEW tier and Groq discontinues preview
   * models without notice. On a model-gone error ONLY, retry once on the
   * production-tier fallback so a retirement degrades to a slightly different
   * answer instead of a dead provider.
   *
   * Auth failures and rate limits are deliberately NOT retried — laddering there
   * fires a second doomed request and reports the wrong remedy to the user
   * ("model retired" when the key is simply invalid).
   *
   * Streaming callers are safe because this resolves the create() call, which
   * happens BEFORE the first token is yielded; a mid-stream failure is never
   * retried, since that would duplicate output.
   *
   * The VISION paths deliberately do NOT come through here: groqFallbackFor()
   * only ladders text ids, and if GROQ_VISION_MODEL is retired Groq hosts
   * nothing that accepts an image — the vision chain must fall through to
   * another provider rather than silently answer text-only.
   */
  private async createGroqCompletion(request: any, opts?: { signal?: AbortSignal; strictModel?: boolean; maxRetries?: number }): Promise<any> {
    if (!this.groqClient) throw new Error("Groq client not initialized");
    const sdkOptions = opts?.signal || opts?.maxRetries !== undefined
      ? { ...(opts?.signal ? { signal: opts.signal } : {}), ...(opts?.maxRetries !== undefined ? { maxRetries: opts.maxRetries } : {}) }
      : undefined;
    // KNOWN-GONE MEMO (code-review 2026-08-23): after a retirement, every call
    // used to pay a doomed full-payload round trip to the dead model before
    // laddering — callers keep passing the module const. Skip straight to the
    // fallback rung when this process has already seen the model die.
    const { markGroqModelGone, isGroqModelKnownGone, isRetiredModelId, groqReasoningParams } = require('./llm/groqModels') as typeof import('./llm/groqModels');
    // A RETIRED id with a named successor is known-gone before the first call,
    // not after it: no process should pay a doomed round trip to learn what
    // the deprecations page already says. (Retired ids without a successor
    // return null below and take the normal path, as before.)
    if (!opts?.strictModel && (isGroqModelKnownGone(request?.model) || isRetiredModelId(request?.model))) {
      const memoFallback = groqFallbackFor(request?.model);
      if (memoFallback) {
        return await this.createGroqCompletion({ ...request, model: memoFallback }, opts);
      }
    }
    // REASONING CONTROL, recomputed PER ATTEMPT (2026-09-03). Bound to the model
    // actually being sent, never to what the caller asked for: both fallback
    // rungs below swap `model`, and `reasoning_effort:'none'` is valid on the
    // qwen3 primary but a hard 400 on the gpt-oss production rung. Any inherited
    // value is dropped first so a re-entrant call can't carry a stale param down
    // the ladder. See groqReasoningParams for the live probe that measured this.
    const withReasoning = (r: any) => {
      const { reasoning_effort: _drop, ...rest } = r || {};
      return { ...rest, ...groqReasoningParams(r?.model) };
    };
    try {
      return await this.groqClient.chat.completions.create(withReasoning(request), sdkOptions as any);
    } catch (err: any) {
      const gone = !opts?.signal?.aborted && isGroqModelGone(err);
      // NOTIFY DISCOVERY BEFORE the exhausted-ladder throw (code-review
      // 2026-08-23): the old order (`if (!fallback) throw`) meant a model-gone
      // on an OFF-LADDER id — exactly the discovery-promoted tier ids that
      // only rediscovery can heal — never fired onModelError, so the Groq
      // path stayed dead until the next scheduled discovery instead of
      // self-healing.
      if (gone) {
        markGroqModelGone(request?.model);
        this.modelVersionManager.onModelError(request?.model).catch(() => { });
      }
      const fallback = gone && !opts?.strictModel ? groqFallbackFor(request?.model) : null;
      if (!fallback) throw err;
      console.warn(`[LLMHelper] Groq model ${request?.model} is gone — retrying on ${fallback}`);
      return await this.groqClient.chat.completions.create(withReasoning({ ...request, model: fallback }), sdkOptions as any);
    }
  }

  private async generateWithGroq(userMessage: string, modelId: string = GROQ_MODEL, systemPrompt?: string): Promise<string> {
    if (this.isLocalOnlyMode) throw new Error("Cloud providers disabled in local-only mode");
    if (!this.groqClient) throw new Error("Groq client not initialized");
    this.assertOutboundScopes('groq', userMessage);

    await this.rateLimiters.groq.acquire();

    const messages: any[] = [];
    if (systemPrompt) {
      // CACHE-CACHEABLE PREFIX: must come first, must be byte-identical across turns.
      messages.push({ role: "system", content: systemPrompt });
    }
    messages.push({ role: "user", content: userMessage });

    const response = await this.createGroqCompletion({
      model: modelId,
      messages,
      temperature: 0.4,
      max_tokens: 8192,
      stream: false
    });

    // Non-streaming: no stream filter can cover this read, so apply the one-shot
    // form. createGroqCompletion already sends reasoning_effort:'none' for a
    // qwen3 model, making this belt-and-braces — but a user-picked or
    // discovery-promoted Groq id that thinks and takes no such param would
    // otherwise return its <think> block as the answer.
    return stripLeadingReasoningBlock(response.choices[0]?.message?.content || "");
  }

  /**
   * Non-streaming OpenAI generation with proper system/user separation
   */
  /**
   * Routes AI generation through the Natively API backend (Gemini-powered).
   */
  private async generateWithNatively(userMessage: string, systemPrompt?: string, imagePaths?: string[], opts?: { purpose?: 'extraction' | 'decision'; timeoutMs?: number; signal?: AbortSignal }): Promise<string> {
    this.assertOutboundScopes('natively', userMessage, imagePaths);
    // Prefer the in-memory field; fall back to CredentialsManager for the direct-routing path
    // where currentModelId === 'natively' but setNativelyKey() wasn't called yet.
    const e2eLocalToken =
      process.env.NATIVELY_E2E === '1' ? (process.env.NATIVELY_E2E_LOCAL_TEST_TOKEN || '') : '';
    let nativelyKey = this.nativelyKey;
    if (!nativelyKey) {
      const { CredentialsManager } = require('./services/CredentialsManager');
      nativelyKey = CredentialsManager.getInstance().getNativelyApiKey() || null;
    }
    if (!nativelyKey && !e2eLocalToken) throw new Error('Natively API key not set');

    const endpointUrl = `${NATIVELY_API_URL}/v1/chat`;
    const requestId = makeRequestId('nat_json');
    const nativelyProbe = this.assertNativelyNotBlocked(requestId);
    const requestStartedAt = nowMs();
    // When the key is the trial sentinel, authenticate with the real trial token
    // instead — the server validates x-trial-token, not __trial__ as an API key.
    const headers: any = { 'Content-Type': 'application/json', 'X-Request-Id': requestId, ...nativelyIdentityHeaders() };
    if (e2eLocalToken) {
      headers['x-natively-local-test'] = e2eLocalToken;
    } else if (nativelyKey === TRIAL_SENTINEL_KEY) {
      const { CredentialsManager } = require('./services/CredentialsManager');
      const trialToken = CredentialsManager.getInstance().getTrialToken();
      if (!trialToken) { this.noteNativelyNoAnswer(nativelyProbe, false); throw new Error('Trial token not found'); }
      headers['x-trial-token'] = trialToken;
    } else {
      headers['x-natively-key'] = nativelyKey;
    }

    const body: any = { messages: [{ role: 'user', content: userMessage }] };

    // Signal fast mode so the server uses its fast tier. Sent with screenshots
    // too, and that is fine: the tier is Gemini Flash-Lite, which reads the
    // images, and MiniMax only when minimaxTierEligible() allows images
    // (natively-api server.js, routeChat / routeChatStream).
    if (this.groqFastTextMode) body.fast_mode = true;

    // EXTRACTION hint: opt-in signal that this is a structured document extraction
    // (resume/JD). The server routes it through a dedicated flash-lite→3.7-flash
    // loop (3 cycles, then hard-fail) and NEVER escalates to MiniMax/Pro/Scout.
    // Advisory + backward-compatible: older servers drop the unknown field and use
    // their normal flash-first chain. Never combined with fast_mode (opposite intents).
    if (opts?.purpose === 'extraction') {
      body.purpose = 'extraction';
      delete body.fast_mode;
    }
    // DECISION hint: an Auto Answer yes/no verdict. The server pins it to
    // gemini-3.1-flash-lite and skips the DeepSeek-default primary. Until
    // 2026-09-26 the caller passed it and this function dropped it, so every
    // Natively judge went to deepseek-flash (1.3-2.2 s, measured) and overran
    // its 1.8 s rung — live, the verdict timed out and only a trailing '?'
    // still fired the answer.
    if (opts?.purpose === 'decision') {
      body.purpose = 'decision';
      delete body.fast_mode;
    }

    // Send images as a structured array so the server can build proper Gemini inlineData parts.
    // Embedding base64 in the text content would be truncated at 4000 chars and treated as text.
    //
    // Compress before sending: retina screenshots are 2-5 MB PNG; the Natively API body limit
    // is 4 MB. Resize to max 1920px (above the 1470px logical resolution of a MacBook Air, so
    // no detail is lost) and encode as JPEG 85% — typically 200-250 KB per image.
    // 4 screenshots × ~278KB base64 = ~1.1 MB, well within the 4 MB server limit.
    if (imagePaths?.length) {
      const images: { mime_type: string; data: string }[] = [];
      // Screenshots that could not be attached. Sent as images_failed so the
      // server tells the model the screenshot did not come through, instead of
      // the question being answered as if there never was one (2026-12-02).
      let imagesFailed = 0;
      for (const p of imagePaths) {
        if (fs.existsSync(p)) {
          try {
            // Usually made already, right after ⌘/Ctrl+H (services/screen/preparedJpeg).
            // sharp first, Electron's nativeImage when sharp cannot encode it.
            const compressed = await preparedJpeg(p, NATIVELY_API_JPEG);
            images.push({ mime_type: 'image/jpeg', data: compressed.toString('base64') });
          } catch (compressErr: any) {
            // Last resort: the file as it is, labelled by its real type.
            console.warn('[LLMHelper] Image compression failed, sending raw:', compressErr.message);
            try {
              const imageData = await fs.promises.readFile(p);
              if (imageData.length > 500 * 1024) {
                console.warn('[LLMHelper] Raw fallback image too large to send, skipping:', p);
                imagesFailed++;
                continue;
              }
              if (isPngOrJpeg(imageData)) {
                console.warn('[LLMHelper] Screenshot is unreadable (both encoders failed on a PNG/JPEG), skipping:', p);
                imagesFailed++;
                continue;
              }
              const { imageMimeTypeFromPath } = require('./utils/curlUtils') as typeof import('./utils/curlUtils');
              images.push({ mime_type: imageMimeTypeFromPath(p), data: imageData.toString('base64') });
            } catch (readErr: any) {
              console.warn('[LLMHelper] Screenshot could not be read, skipping:', readErr?.message);
              imagesFailed++;
            }
          }
        } else {
          imagesFailed++;
        }
      }
      if (images.length) body.images = images;
      if (imagesFailed > 0) body.images_failed = imagesFailed;
    }
    if (systemPrompt) body.system = systemPrompt;
    if (this.aiResponseLanguage) {
      // 'auto' AND 'English' are both forwarded — the server injects for each.
      // English used to be excluded here, which (together with the empty prompt
      // suffix above) left an English-pinned turn with no directive at all.
      body.language = this.aiResponseLanguage;
    }

    // 8s hard cap by default: a `fetch failed` network error without this can stall the
    // provider waterfall for 25-30s before the OS-level TCP reset fires. Callers doing a
    // DENSE structured extraction (meeting notes) pass a larger bound — 8s is far too
    // short for that, and silently selected for sparse output.
    // `?? 8000` (not `opts?.timeoutMs || 8000`) so an explicit 0 is impossible
    // to pass by accident, and so a caller that hands us `undefined` still gets
    // the documented default. Callers doing a dense extraction — meeting notes,
    // and now the screen-understanding vision rung — pass their own bound.
    const timeoutMs = opts?.timeoutMs ?? 8000;
    // Overall-deadline signal covers BOTH connect AND the body read below. Without
    // a read-phase bound, a server that sends headers then hangs the body would
    // stall `response.json()` forever (the 8s fetch-signal only covers connect).
    // 45s is generous for a non-streaming completion body while still failing in
    // bounded time.
    // Must stay above timeoutMs or it becomes the new binding constraint.
    const OVERALL_DEADLINE_MS = Math.max(45_000, timeoutMs + 15_000);
    const overallController = new AbortController();
    const overallTimer = setTimeout(() => overallController.abort(), OVERALL_DEADLINE_MS);
    let response: Response;
    try {
      const serializedBody = JSON.stringify(body);
      require('./llm/providerPayloadCapture').captureProviderPayload({
        provider: 'natively_gateway',
        classification: 'exact_serialized_provider_payload',
        payload: body,
        serializedPayload: serializedBody,
      });
      response = await fetch(endpointUrl, {
        method: 'POST',
        headers,
        body: serializedBody,
        // opts.signal is the CALLER's cancellation (the vision chain's
        // per-attempt controller). Including it here is what lets an upstream
        // deadline actually tear this request down instead of leaving it
        // running while the caller has already moved on.
        signal: AbortSignal.any(
          [AbortSignal.timeout(timeoutMs), overallController.signal, opts?.signal].filter(Boolean) as AbortSignal[],
        ),
      });
    } catch (fetchErr: any) {
      clearTimeout(overallTimer);
      const durationMs = Math.round(nowMs() - requestStartedAt);
      console.error('[NativelyAPI] JSON pre-response failure', {
        requestId,
        endpoint: endpointUrl,
        method: 'POST',
        stage: 'pre_response',
        model: this.currentModelId,
        provider: 'natively',
        timeoutMs,
        durationMs,
        error: summarizeFetchError(fetchErr),
      });
      this.noteNativelyNoAnswer(nativelyProbe, true);
      throw new Error(`Natively API request failed before response requestId=${requestId} endpoint=${endpointUrl} method=POST timeoutMs=${timeoutMs} durationMs=${durationMs} ${formatFetchError(fetchErr)}`);
    }

    // The overall-deadline timer must be cleared on EVERY post-connect exit
    // (http-error, parse-error, success) so it never fires after we're done and
    // never leaks. The reads below are covered by overallController.signal.
    try {
      const serverRequestId = response.headers.get('x-request-id');
      if (!response.ok) {
        const errText = await response.text().catch(() => '');
        let errData: any = {};
        try { errData = errText ? JSON.parse(errText) : {}; } catch { errData = {}; }
        this.noteNativelyPlanLimit(response.status, response.headers, errData, nativelyKey === TRIAL_SENTINEL_KEY);
        console.error('[NativelyAPI] JSON HTTP failure', {
          requestId,
          serverRequestId,
          endpoint: endpointUrl,
          method: 'POST',
          stage: 'http_status',
          status: response.status,
          statusText: response.statusText,
          model: this.currentModelId,
          provider: 'natively',
          timeoutMs,
          durationMs: Math.round(nowMs() - requestStartedAt),
          responseBody: errText.slice(0, 1000),
        });
        throw new Error(`Natively API HTTP ${response.status} requestId=${requestId} serverRequestId=${serverRequestId || 'n/a'} endpoint=${endpointUrl}: ${errData.error || errText.slice(0, 300) || 'unknown'}`);
      }
      // Answered: an allowance block (a refused request, then an upgrade) is over.
      this.noteNativelyAnswered();

      let data: any;
      try {
        data = await response.json();
      } catch (parseErr: any) {
        console.error('[NativelyAPI] JSON parse failure', {
          requestId,
          serverRequestId,
          endpoint: endpointUrl,
          method: 'POST',
          stage: 'after_response',
          status: response.status,
          model: this.currentModelId,
          provider: 'natively',
          durationMs: Math.round(nowMs() - requestStartedAt),
          error: summarizeFetchError(parseErr),
        });
        throw new Error(`Natively API invalid JSON response requestId=${requestId} serverRequestId=${serverRequestId || 'n/a'} ${formatFetchError(parseErr)}`);
      }
      console.log('[NativelyAPI] JSON completed', {
        requestId,
        serverRequestId,
        endpoint: endpointUrl,
        method: 'POST',
        status: response.status,
        model: this.currentModelId,
        provider: 'natively',
        serverModel: data?.model,
        timeoutMs,
        durationMs: Math.round(nowMs() - requestStartedAt),
        chars: typeof data?.content === 'string' ? data.content.length : 0,
      });
      return data.content || '';
    } finally {
      clearTimeout(overallTimer);
    }
  }

  /**
   * Non-streaming OpenAI generation with proper system/user separation.
   * PREFIX CACHING: see streamWithOpenai for the caching contract.
   */
  private async generateWithOpenai(userMessage: string, systemPrompt?: string, imagePaths?: string[], modelId?: string, circuitKey?: string): Promise<string> {
    if (this.isLocalOnlyMode) throw new Error("Cloud providers disabled in local-only mode");
    if (!this.openaiClient) throw new Error("OpenAI client not initialized");
    this.assertOutboundScopes('openai', userMessage, imagePaths);

    await this.rateLimiters.openai.acquire();

    // Use explicit override, then current model if it's OpenAI, else baseline constant
    const model = modelId || (this.isOpenAiModel(this.cloudSelectionId()) ? this.cloudSelectionId() : OPENAI_MODEL);

    const messages: any[] = [];
    if (systemPrompt) {
      messages.push({ role: "system", content: systemPrompt });
    }

    if (imagePaths?.length) {
      const contentParts: any[] = [{ type: "text", text: userMessage }];
      for (const p of imagePaths) {
        if (fs.existsSync(p)) {
          const { mimeType, data } = await this.processImage(p);
          contentParts.push({ type: "image_url", image_url: { url: `data:${mimeType};base64,${data}` } });
        }
      }
      messages.push({ role: "user", content: contentParts });
    } else {
      messages.push({ role: "user", content: userMessage });
    }

    const cacheKey = this.getOpenAiPromptCacheKey(systemPrompt);
    const request = {
      model,
      messages,
      // OPENAI_NO_SAMPLING_PARAMS — do NOT add temperature/seed/top_p here (gpt-5/o-series 400 on them).
      max_completion_tokens: model.toLowerCase().includes('claude') ? this.getClaudeMaxOutput(model) : getOpenAiMaxOutput(model, MAX_OUTPUT_TOKENS),
      ...openaiReasoningParam(model), // minimal reasoning for gpt-5/o-series (fast TTFT)
      ...(cacheKey ? { prompt_cache_key: cacheKey } : {}),
    };
    require('./llm/providerPayloadCapture').captureProviderPayload({
      provider: 'openai', classification: 'sdk_request_object_before_serialization', payload: request,
    });
    const response = await this.withTimeout(
      this.withRetry(() => this.openaiClient!.chat.completions.create(request), 3, circuitKey),
      60000,
      `OpenAI (${model})`
    );

    return stripLeadingReasoningBlock(response.choices[0]?.message?.content || "");
  }

  /**
   * Non-streaming DeepSeek generation via the OpenAI-compatible API.
   * Text-only — image payloads are intentionally not sent. Image-bearing
   * requests are routed away from DeepSeek by the fallback chain.
   */
  private async generateWithDeepseek(userMessage: string, systemPrompt?: string, modelId?: string, opts?: { temperature?: number }): Promise<string> {
    if (this.isLocalOnlyMode) throw new Error("Cloud providers disabled in local-only mode");
    if (!this.deepseekClient) throw new Error("DeepSeek client not initialized");
    // No imagePaths argument — DeepSeek is text-only here; let the scope guard see text payload only.
    this.assertOutboundScopes('deepseek', userMessage);

    await this.rateLimiters.deepseek.acquire();

    const model = deepseekWireModel(modelId || (this.isDeepseekModel(this.cloudSelectionId()) ? this.cloudSelectionId() : DEEPSEEK_MODEL));

    const messages: any[] = [];
    if (systemPrompt) messages.push({ role: "system", content: systemPrompt });
    messages.push({ role: "user", content: userMessage });

    const response = await this.withTimeout(
      this.withRetry(() => this.deepseekClient!.chat.completions.create({
        model,
        messages,
        max_tokens: this.getDeepseekMaxOutput(model),
        ...DEEPSEEK_NO_THINKING,
        // Only the structured ladder sets one (document extraction); every chat caller keeps the provider default.
        ...(typeof opts?.temperature === 'number' ? { temperature: opts.temperature } : {}),
      })),
      60000,
      `DeepSeek (${model})`
    );

    return stripLeadingReasoningBlock(response.choices[0]?.message?.content || "");
  }

  /**
   * Non-streaming generation via a LiteLLM proxy (OpenAI-compatible).
   * The proxy fronts arbitrary upstream models, so images are forwarded when
   * present and the upstream decides whether it supports vision.
   */
  private async generateWithLiteLLM(userMessage: string, systemPrompt?: string, imagePaths?: string[]): Promise<string> {
    if (this.isLocalOnlyMode) throw new Error("Cloud providers disabled in local-only mode");
    if (!this.litellmClient) throw new Error("LiteLLM client not initialized");
    this.assertOutboundScopes('litellm', userMessage, imagePaths);

    await this.rateLimiters.litellm.acquire();

    const litellmModel = this.currentModelId.replace('litellm/', '');
    const messages: any[] = [];
    if (systemPrompt) messages.push({ role: "system", content: systemPrompt });
    if (imagePaths?.length) {
      const content: any[] = [{ type: "text", text: userMessage }, ...await this.buildOpenAiImageParts(imagePaths)];
      messages.push({ role: "user", content });
    } else {
      messages.push({ role: "user", content: userMessage });
    }

    const maxTokens = await this.resolveLitellmMaxTokens(litellmModel);
    const request = {
      model: litellmModel,
      messages,
      max_tokens: maxTokens,
    };
    require('./llm/providerPayloadCapture').captureProviderPayload({
      provider: 'litellm', classification: 'sdk_request_object_before_serialization', payload: request,
    });
    const response = await this.withTimeout(
      this.withRetry(() => this.litellmClient!.chat.completions.create(request)),
      60000,
      `LiteLLM (${litellmModel})`
    );

    return stripLeadingReasoningBlock(response.choices[0]?.message?.content || "");
  }

  /**
   * Non-streaming 9Router call. 9Router decides which upstream serves this, so
   * images are forwarded when present and the chosen upstream decides whether
   * it can read them.
   */
  private async generateWithNinerouter(userMessage: string, systemPrompt?: string, imagePaths?: string[]): Promise<string> {
    if (this.isLocalOnlyMode) throw new Error("Cloud providers disabled in local-only mode");
    if (!this.ninerouterClient) throw new Error("9Router client not initialized");
    this.assertOutboundScopes('ninerouter', userMessage, imagePaths);

    await this.rateLimiters.ninerouter.acquire();

    const ninerouterModel = this.ninerouterWireModel(this.currentModelId);
    const messages: any[] = [];
    if (systemPrompt) messages.push({ role: "system", content: systemPrompt });
    if (imagePaths?.length) {
      const content: any[] = [{ type: "text", text: userMessage }, ...await this.buildOpenAiImageParts(imagePaths)];
      messages.push({ role: "user", content });
    } else {
      messages.push({ role: "user", content: userMessage });
    }

    const maxTokens = await this.resolveNinerouterMaxTokens(ninerouterModel);
    const request = {
      model: ninerouterModel,
      messages,
      max_tokens: maxTokens,
      ...this.ninerouterThinkingParam(),
    };
    require('./llm/providerPayloadCapture').captureProviderPayload({
      provider: 'ninerouter', classification: 'sdk_request_object_before_serialization', payload: request,
    });
    let response: any;
    try {
      response = await this.withTimeout(
        this.withRetry(() => this.ninerouterClient!.chat.completions.create(request)),
        60000,
        `9Router (${ninerouterModel})`
      );
    } catch (e: any) {
      throw Object.assign(new Error(describeNinerouterFailure(e, ninerouterModel)), {
        status: e?.status, provider: 'ninerouter', cause: e,
      });
    }

    const answer = stripLeadingReasoningBlock(response.choices?.[0]?.message?.content || "");
    if (!answer.trim()) {
      // Same silent case as the streaming path. Note the strip runs FIRST: a
      // reply that was nothing but a <think> block is empty once filtered, and
      // is just as useless to the caller as no reply at all.
      throw Object.assign(new Error(describeNinerouterFailure(new Error(NINEROUTER_EMPTY_ANSWER), ninerouterModel)), {
        provider: 'ninerouter',
      });
    }
    return answer;
  }

  private async generateWithNvidiaNim(userMessage: string, systemPrompt?: string, imagePaths?: string[]): Promise<string> {
    if (this.isLocalOnlyMode) throw new Error('Cloud providers disabled in local-only mode');
    if (!this.nvidiaNimClient) throw new Error('NVIDIA NIM client not initialized');
    this.assertOutboundScopes('nvidia_nim', userMessage, imagePaths);
    await this.rateLimiters.nvidia_nim.acquire();
    const model = this.currentModelId.replace('nvidia_nim/', '');
    const messages: any[] = [];
    if (systemPrompt) messages.push({ role: 'system', content: systemPrompt });
    if (imagePaths?.length) {
      const content: any[] = [{ type: 'text', text: userMessage }, ...await this.buildOpenAiImageParts(imagePaths)];
      messages.push({ role: 'user', content });
    } else messages.push({ role: 'user', content: userMessage });
    const response = await this.withTimeout(this.withRetry(() => this.createNvidiaNimCompletion({ model, messages })), 60000, `NVIDIA NIM (${model})`);
    return stripLeadingReasoningBlock(response.choices[0]?.message?.content || "");
  }

  /**
   * OpenRouter's wire model id.
   *
   * Strips ONE segment — Natively's own `openrouter/` routing prefix — and no
   * more. The remainder (`anthropic/claude-sonnet-5`) IS the id OpenRouter
   * expects, so this is deliberately NOT stripProviderRoutingPrefix(), which
   * takes two segments off because the capability table wants a bare name.
   * Getting this wrong sends `claude-sonnet-5`, which OpenRouter 404s.
   */
  private openrouterWireModel(modelId: string): string {
    return (modelId || '').replace(/^openrouter\//, '');
  }

  /**
   * Fetch OpenRouter's catalogue and save which models read images (its
   * input_modalities). Background only: called when an OpenRouter model is
   * selected, never on the answer path. Fresh for a day; a failure keeps the
   * previous answers, is not counted as fresh, and is not retried for 10 min.
   * Nothing is fetched in local-only mode or with OpenRouter switched off.
   */
  public async refreshOpenRouterVisionData(fetchImpl: typeof fetch = fetch): Promise<void> {
    if (this.isLocalOnlyMode || this.isProviderDisabled('openrouter')) return;
    const store = getVisionCapabilityStore();
    const now = Date.now();
    // (A fetchedAt in the future — a clock that was set back — is not fresh.)
    const age = now - (store.fetchedAt('openrouter', '') ?? 0);
    if (age >= 0 && age < OPENROUTER_VISION_TTL_MS) return;
    if (now - this.openrouterVisionLastFailureAt < OPENROUTER_VISION_RETRY_MS) return;
    if (this.openrouterVisionFetch) return this.openrouterVisionFetch;
    this.openrouterVisionFetch = (async () => {
      try {
        const headers: Record<string, string> = {};
        if (this.openrouterApiKey) headers.Authorization = `Bearer ${this.openrouterApiKey}`;
        const resp = await fetchImpl('https://openrouter.ai/api/v1/models', { headers, signal: AbortSignal.timeout(15_000) });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const answers = parseOpenRouterVision(await resp.json());
        if (answers.size === 0) throw new Error('empty catalogue');
        store.replaceProviderAnswers('openrouter', '', answers);
        console.log(`[LLMHelper] OpenRouter vision catalogue: ${answers.size} model(s), ${[...answers.values()].filter(Boolean).length} read images`);
      } catch (err: any) {
        this.openrouterVisionLastFailureAt = Date.now();
        console.warn('[LLMHelper] OpenRouter vision catalogue refresh failed (answers unchanged):', err?.message || err);
      } finally {
        this.openrouterVisionFetch = null;
      }
    })();
    return this.openrouterVisionFetch;
  }

  /**
   * OpenRouter reports mid-stream failures INSIDE a 200 OK body, as
   * `{ error: { code, message }, choices: [{ delta: {}, finish_reason: "error" }] }`
   * (api_reference/streaming). A stream that dies after the headers would
   * otherwise complete with zero content and NO error, and the fallback chain
   * would never engage — the failure class in issue #543, where a swallowed
   * provider rejection reached the user as "ask that once more".
   *
   * WHAT THE SDK ALREADY DOES, verified in node_modules/openai/core/streaming.js
   * at openai@6.38.0: the streaming iterator throws an APIError on any chunk
   * carrying `data.error`. So on the STREAMING path the first branch here is
   * belt-and-braces against an SDK change, and the `finish_reason` branch is the
   * one doing real work — the SDK never inspects that field.
   *
   * On the BLOCKING path neither is redundant: that decoder only throws on HTTP
   * status, so a 200 whose body carries an `error` object returns normally and
   * `choices[0].message.content` is undefined — a silent empty answer.
   */
  private assertNoOpenRouterStreamError(chunk: any, model: string): void {
    const err = chunk?.error;
    if (err) {
      const code = err.code ?? err.metadata?.error_type ?? 'error';
      throw new Error(`OpenRouter (${model}) stream error [${code}]: ${err.message || 'provider failed mid-stream'}`);
    }
    if (chunk?.choices?.[0]?.finish_reason === 'error') {
      throw new Error(`OpenRouter (${model}) ended the stream with finish_reason=error`);
    }
  }

  /** Shared message builder — identical on the blocking and streaming paths. */
  private async buildOpenRouterMessages(userMessage: string, systemPrompt?: string, imagePaths?: string[]): Promise<any[]> {
    const messages: any[] = [];
    if (systemPrompt) messages.push({ role: 'system', content: systemPrompt });
    if (imagePaths?.length) {
      messages.push({ role: 'user', content: [{ type: 'text', text: userMessage }, ...await this.buildOpenAiImageParts(imagePaths)] });
    } else messages.push({ role: 'user', content: userMessage });
    return messages;
  }

  private async generateWithOpenRouter(userMessage: string, systemPrompt?: string, imagePaths?: string[]): Promise<string> {
    if (this.isLocalOnlyMode) throw new Error('Cloud providers disabled in local-only mode');
    const client = this.openrouterClient;
    if (!client) throw new Error('OpenRouter client not initialized');
    this.assertOutboundScopes('openrouter', userMessage, imagePaths);
    await this.rateLimiters.openrouter.acquire();
    const model = this.openrouterWireModel(this.currentModelId);
    const messages = await this.buildOpenRouterMessages(userMessage, systemPrompt, imagePaths);
    const response = await this.withTimeout(
      this.withRetry(() => client.chat.completions.create({ model, messages })),
      60000,
      `OpenRouter (${model})`
    );
    // Load-bearing here: the SDK only throws on HTTP status, so a 200 carrying
    // an error body would otherwise return an empty string as a real answer.
    this.assertNoOpenRouterStreamError(response, model);
    return stripLeadingReasoningBlock((response as any).choices?.[0]?.message?.content || "");
  }

  /**
   * In-band stream errors.
   *
   * MEASURED 2026-09-18, and the common case is better than feared: an
   * out-of-group model is refused with a clean HTTP 404 + `{"error":{"code":
   * "model_not_found"}}` on BOTH the blocking and streaming endpoints, so the
   * SDK throws on status and this check never sees it.
   *
   * It stays for the case that status cannot cover: a relay picks its upstream
   * AFTER responding, so an upstream that dies mid-stream (the "no available
   * account" / channel-exhausted family) arrives inside an already-200 body.
   * That is issue #543's failure mode — a swallowed provider rejection reaches
   * the user as "ask that once more" while the fallback chain never engages,
   * because nothing threw.
   */
  /**
   * A protocol/group mismatch is the one Fluxion failure a user can actually fix
   * from Settings, so it gets named. Measured shape (GLM-group key on
   * /v1/messages): HTTP 403 `{"message":"This group does not allow /v1/messages
   * dispatch","type":"permission_error"}`. Without this it surfaces as a bare
   * 403, which reads like a dead key rather than one wrong toggle.
   */
  private explainFluxionProtocolMismatch(err: any): string | null {
    const status = err?.status ?? err?.response?.status;
    const body = err?.error?.message ?? err?.response?.data?.message ?? err?.message ?? '';
    if (status === 403 && /does not allow \/v1\/messages dispatch/i.test(String(body))) {
      return 'Sidrune rejected the Anthropic API format for this key\'s group. '
        + 'Open Settings > AI Providers > Sidrune AI and switch API format to OpenAI.';
    }
    return null;
  }

  private assertNoFluxionStreamError(chunk: any, model: string): void {
    const err = chunk?.error;
    if (err) {
      const code = err.code ?? err.type ?? 'error';
      throw new Error(`Sidrune (${model}) stream error [${code}]: ${err.message || 'gateway failed mid-stream'}`);
    }
    if (chunk?.choices?.[0]?.finish_reason === 'error') {
      throw new Error(`Sidrune (${model}) ended the stream with finish_reason=error`);
    }
  }

  /**
   * Anthropic-protocol request body for a Fluxion Claude-group key.
   *
   * Deliberately plainer than the native Claude path: the system prompt goes as
   * a STRING, not as buildClaudeSystemBlocks' cache_control blocks. Prompt
   * caching is an upstream-account feature and a relay may be pooling accounts
   * per request, so cache blocks would at best not engage and at worst be
   * rejected by a strict gateway. getClaudeMaxOutput IS reused — it is keyed on
   * the bare model name, which is exactly what a Fluxion wire id is, and it
   * falls back to 8192 for the non-Claude models an all-model group may serve.
   *
   * NO THINKING / EFFORT PARAMETERS, and that is not an omission. Measured
   * 2026-09-19 against the live gateway on claude-sonnet-5: `thinking:{type:
   * "adaptive"}`, `thinking:{type:"enabled",budget_tokens:N}`,
   * `output_config:{effort:"high"}` and `reasoning_effort` on the OpenAI path
   * ALL returned HTTP 200 with zero thinking blocks and unchanged output. The
   * giveaway is that `budget_tokens` is a hard 400 on Sonnet 5 at the real
   * Anthropic API, and so is `thinking:{type:"totally-invalid"}` — both came
   * back 200 here, as did an invented top-level field. The gateway strips what
   * it does not recognise, so sending these would cost bytes and buy nothing,
   * and exposing a thinking control in the UI would be a dead switch.
   */
  private buildFluxionAnthropicRequest(model: string, userMessage: string, systemPrompt?: string, content?: any[]): any {
    return {
      model,
      max_tokens: this.getClaudeMaxOutput(model),
      ...(systemPrompt ? { system: systemPrompt } : {}),
      messages: [{ role: 'user' as const, content: content ?? userMessage }],
    };
  }

  /** Base64 `image` blocks for the Anthropic protocol, mirroring generateWithClaude. */
  private async buildFluxionAnthropicContent(userMessage: string, imagePaths?: string[]): Promise<any[]> {
    const content: any[] = [];
    if (imagePaths?.length) {
      for (const p of imagePaths) {
        if (fs.existsSync(p)) {
          const { mimeType, data } = await this.processImage(p);
          content.push({
            type: 'image',
            source: { type: 'base64', media_type: mimeType as 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp', data },
          });
        }
      }
    }
    content.push({ type: 'text', text: userMessage });
    return content;
  }

  private async generateWithFluxion(userMessage: string, systemPrompt?: string, imagePaths?: string[], modelId?: string): Promise<string> {
    if (this.isLocalOnlyMode) throw new Error('Cloud providers disabled in local-only mode');
    this.assertOutboundScopes('fluxion', userMessage, imagePaths);
    await this.rateLimiters.fluxion.acquire();
    const model = this.fluxionWireModel(modelId || this.currentModelId);

    if (this.fluxionProtocol === 'anthropic') {
      const client = this.fluxionAnthropicClient;
      if (!client) throw new Error('Sidrune client not initialized');
      const content = await this.buildFluxionAnthropicContent(userMessage, imagePaths);
      const request = this.buildFluxionAnthropicRequest(model, userMessage, systemPrompt, content);
      let response;
      try {
        response = await this.withTimeout(
          this.withRetry(async () => await client.messages.stream(request).finalMessage()),
          120000,
          `Sidrune (${model})`
        );
      } catch (e: any) {
        const hint = this.explainFluxionProtocolMismatch(e);
        throw hint ? new Error(hint) : e;
      }
      const textBlock = (response as any).content?.find((b: any) => b.type === 'text');
      const stopped = claudeStopReasonError('Sidrune', model, (response as any).stop_reason, Boolean(textBlock?.text));
      if (stopped) throw stopped;
      return textBlock?.text || '';
    }

    const client = this.fluxionOpenAIClient;
    if (!client) throw new Error('Sidrune client not initialized');
    const messages = await this.buildOpenRouterMessages(userMessage, systemPrompt, imagePaths);
    // STREAMS AND ACCUMULATES rather than calling the non-streaming endpoint —
    // the same trick generateWithClaude uses, for a different reason. Measured
    // 2026-09-19: Fluxion's NON-streaming /v1/chat/completions hangs on the GLM
    // group, 1/5 requests completing and the other four still open at 45s, while
    // the streaming endpoint answered 5/5 in ~4s on the identical key and model.
    // The Claude group was 5/5 on both. So this path is the one that decides
    // whether a screenshot turn works at all for a GLM-group user:
    // runVisionRequest('fluxion') and the non-streaming cloud cascade both land
    // here, and a hang there is a 60s stall followed by a failure.
    //
    // Callers see no difference — the accumulated string is what they already
    // expected — and the per-chunk error check is strictly better than the
    // single-response one it replaces.
    const text = await this.withTimeout(
      this.withRetry(async () => {
        const stream = await client.chat.completions.create({ model, messages, stream: true }) as any;
        let acc = '';
        for await (const chunk of stream) {
          this.assertNoFluxionStreamError(chunk, model);
          const piece = chunk.choices?.[0]?.delta?.content;
          if (piece) acc += piece;
        }
        return acc;
      }),
      60000,
      `Sidrune (${model})`
    );
    return stripLeadingReasoningBlock(text || '');
  }

  private async * streamWithFluxion(userMessage: string, systemPrompt?: string, imagePaths?: string[], abortSignal?: AbortSignal, modelId?: string): AsyncGenerator<string, void, unknown> {
    if (this.isLocalOnlyMode) throw new Error('Cloud providers disabled in local-only mode');
    this.assertOutboundScopes('fluxion', userMessage, imagePaths);
    await this.rateLimiters.fluxion.acquire();
    const model = this.fluxionWireModel(modelId || this.currentModelId);
    if (abortSignal?.aborted) return;

    if (this.fluxionProtocol === 'anthropic') {
      const client = this.fluxionAnthropicClient;
      if (!client) throw new Error('Sidrune client not initialized');
      const content = await this.buildFluxionAnthropicContent(userMessage, imagePaths);
      const request = this.buildFluxionAnthropicRequest(model, userMessage, systemPrompt, content);
      const stream = client.messages.stream(request);
      const onAbort = () => { try { stream.abort(); } catch {} };
      abortSignal?.addEventListener('abort', onAbort, { once: true });
      let stopReason: unknown;
      let sawText = false;
      try {
        for await (const event of stream) {
          if (abortSignal?.aborted) return;
          if (event.type === 'content_block_delta' && (event as any).delta?.type === 'text_delta') {
            if ((event as any).delta.text) sawText = true;
            yield (event as any).delta.text;
          } else if (event.type === 'message_delta') {
            stopReason = (event as any).delta?.stop_reason;
          }
        }
      } catch (e: any) {
        const hint = this.explainFluxionProtocolMismatch(e);
        throw hint ? new Error(hint) : e;
      } finally {
        abortSignal?.removeEventListener('abort', onAbort);
      }
      const stopped = claudeStopReasonError('Sidrune', model, stopReason, sawText);
      if (stopped) throw stopped;
      return;
    }

    const client = this.fluxionOpenAIClient;
    if (!client) throw new Error('Sidrune client not initialized');
    const messages = await this.buildOpenRouterMessages(userMessage, systemPrompt, imagePaths);
    const stream = await client.chat.completions.create({ model, messages, stream: true }, { signal: abortSignal, ...sdkRetryOptions(abortSignal) }) as any;
    try {
      for await (const chunk of stream) {
        if (abortSignal?.aborted) return;
        // BEFORE reading the delta: a chunk can carry an error and an empty
        // delta at once, and yielding "" first would hide it.
        this.assertNoFluxionStreamError(chunk, model);
        const content = chunk.choices?.[0]?.delta?.content;
        if (content) yield content;
      }
    }
    finally { if (abortSignal?.aborted && typeof (stream as any).abort === 'function') (stream as any).abort(); }
  }

  /**
   * In-band failure inside an already-200 AgentRouter stream. The openai SDK
   * already throws on a chunk carrying `error`; `finish_reason: "error"` is the
   * shape it lets through, and a relay that loses its upstream mid-answer is
   * exactly where that comes from. Explained like every other AgentRouter error.
   */
  private assertNoAgentRouterStreamError(chunk: any, model: string): void {
    if (chunk?.error) throw agentRouterError(Object.assign(new Error(String(chunk.error.message || 'gateway failed mid-stream')), { error: chunk.error }), model);
    if (chunk?.choices?.[0]?.finish_reason === 'error') {
      throw new Error(`AgentRouter (${model}) ended the stream with finish_reason=error`);
    }
  }

  /**
   * Chat Completions parameters for an AgentRouter model, taken from the NATIVE
   * streamer for the same family so an AgentRouter answer is generated exactly
   * the way the direct provider's would be, and the two cannot drift apart:
   *
   *   deepseek-*  = streamWithDeepseek: temperature 0.2, seed 7, max_tokens
   *                 getDeepseekMaxOutput (8192), thinking disabled.
   *   gpt-* / o*  = streamWithOpenai: max_completion_tokens getOpenAiMaxOutput,
   *                 openaiReasoningParam; NO temperature or seed — reasoning
   *                 models 400 on non-default sampling (OpenAiNoSamplingParams).
   *   anything else (a future glm-*, say): the interactive temperature only,
   *                 and the gateway's own output default.
   *
   * The first version sent NONE of these, so AgentRouter DeepSeek ran at the
   * gateway's default temperature with its default output cap while direct
   * DeepSeek ran at 0.2 / seed 7 / 8192 — same prompt, different generation.
   * `opts` is the fast-model seam's override (a small cap, temperature 0).
   */
  private agentRouterOpenAIParams(model: string, opts?: AgentRouterCallOptions, promptParts: Array<string | undefined> = []): Record<string, unknown> {
    if (isDeepseekModelId(model)) {
      return {
        temperature: opts?.temperature ?? INTERACTIVE_TEMPERATURE,
        seed: interactiveSeedFor('agentrouter', [model, ...promptParts]),
        max_tokens: opts?.maxTokens ?? this.getDeepseekMaxOutput(model),
        ...DEEPSEEK_NO_THINKING,
      };
    }
    if (/^(?:gpt-|o\d)/i.test(model)) {
      return {
        // The fast seam's 256 is too small for a reasoning model's hidden
        // tokens; native callFastModel gives OpenAI 512 for the same reason.
        max_completion_tokens: opts?.maxTokens ? Math.max(opts.maxTokens, 512) : getOpenAiMaxOutput(model, MAX_OUTPUT_TOKENS),
        ...openaiReasoningParam(model),
      };
    }
    return {
      temperature: opts?.temperature ?? INTERACTIVE_TEMPERATURE,
      ...(opts?.maxTokens ? { max_tokens: opts.maxTokens } : {}),
    };
  }

  /**
   * Anthropic Messages parameters. For a Claude model = what
   * streamWithClaude sends: getClaudeMaxOutput, temperature 0.2 where the model
   * accepts one (claudeAcceptsSamplingParams), thinking off in the form the
   * model accepts (claudeThinkingParam), for first-token time.
   * The system prompt stays a plain string, not cache blocks — see
   * buildFluxionAnthropicRequest for why a relay cannot use them.
   */
  private agentRouterAnthropicParams(model: string, opts?: AgentRouterCallOptions): Record<string, unknown> {
    // DeepSeek rides this route too (see agentRouterProtocolFor), and takes
    // streamWithDeepseek's values, not Claude's: getDeepseekMaxOutput, 0.2,
    // thinking off. NO seed — the Anthropic API has none, and direct
    // DeepSeek's seed did not make its replies repeatable anyway (measured).
    // Temperature only where the model takes it: DeepSeek does (measured on
    // this route), and so do Claude models up to 4.6 — Opus 4.7+ and the
    // Claude 5 families 400 on it, which is exactly what AgentRouter's
    // claude-opus-5 and claude-opus-4-8 are.
    const deepseek = isDeepseekModelId(model);
    const temperature = opts?.temperature ?? INTERACTIVE_TEMPERATURE;
    return {
      max_tokens: opts?.maxTokens ?? (deepseek ? this.getDeepseekMaxOutput(model) : this.getClaudeMaxOutput(model)),
      ...((deepseek || claudeAcceptsSamplingParams(model)) ? { temperature } : {}),
      // DeepSeek takes `disabled`. A Claude model gets what native Claude sends:
      // Opus 5.5 / Fable 400 on `disabled` and Sonnet 5.5 needs `between_tools`,
      // and AgentRouter lists claude-opus-5-5 for some groups (agentRouter.ts, fact 7).
      ...(deepseek ? { thinking: { type: 'disabled' as const } } : claudeThinkingParam(model)),
    };
  }

  /**
   * The system prompt an AgentRouter turn falls back to when the caller did not
   * compose one: the native family's own. Claude models get CLAUDE_SYSTEM_PROMPT
   * exactly as the direct Claude rung does; everything else the OpenAI-shaped
   * one, as direct DeepSeek and OpenAI do.
   */
  private agentRouterDefaultSystemPrompt(modelId: string): string {
    // Keyed on the model FAMILY, never the protocol: DeepSeek travels the
    // Anthropic route but is DeepSeek, and direct DeepSeek uses the OpenAI one.
    return isAgentRouterClaudeWireModel(agentRouterWireModel(modelId)) ? CLAUDE_SYSTEM_PROMPT : OPENAI_SYSTEM_PROMPT;
  }

  /**
   * AgentRouter, blocking. DRAINS THE STREAMING ADAPTER rather than calling a
   * non-streaming endpoint: a non-streaming /v1/messages reply comes back as
   * `text/plain` (measured), which the Anthropic SDK does not parse, so
   * `.content` was undefined and the "answer" was an empty string with no
   * error. Streaming is the one path measured to work on both protocols, and
   * sharing it keeps every quirk (null chunks, DeepSeek thinking, error
   * mapping) in one place.
   *
   * No withRetry: it retries anything whose message contains "503", and here a
   * 503 means "no channel for this model", which a retry cannot fix and which
   * the gateway's terms would read as hammering. The SDK's own single retry
   * (createAgentRouterClients) covers a dropped connection.
   */
  private async generateWithAgentRouter(userMessage: string, systemPrompt?: string, imagePaths?: string[], modelId?: string, signal?: AbortSignal, opts?: AgentRouterCallOptions): Promise<string> {
    const model = agentRouterWireModel(modelId || this.currentModelId);
    const timeoutMs = 120000;
    const deadline = AbortSignal.timeout(timeoutMs);
    const combined = signal ? AbortSignal.any([signal, deadline]) : deadline;
    let text = '';
    // `opts` is set by the structured ladder only (document extraction); every chat caller keeps the route's defaults.
    for await (const piece of this.streamWithAgentRouter(userMessage, systemPrompt, imagePaths, combined, modelId, opts)) text += piece;
    // The stream returns quietly on abort, which is right for a live answer and
    // wrong here: a blocking caller would take the partial text as complete.
    if (combined.aborted) {
      if (signal?.aborted) throw Object.assign(new Error(`AgentRouter (${model}) aborted`), { name: 'AbortError' });
      throw new Error(`AgentRouter (${model}) timed out after ${timeoutMs}ms`);
    }
    return stripLeadingReasoningBlock(text);
  }

  /**
   * AgentRouter, streaming. The protocol is chosen per MODEL
   * (agentRouterProtocolFor): Claude and DeepSeek on the Anthropic Messages
   * API, everything else on Chat Completions — DeepSeek there because the Chat
   * Completions route ignored its thinking-off switch (measured; the function's
   * comment has the numbers). Every failure goes through agentRouterError(), so a user reads
   * "today's Claude allowance is used up" rather than a bare 402.
   */
  private async * streamWithAgentRouter(
    userMessage: string,
    systemPrompt?: string,
    imagePaths?: string[],
    abortSignal?: AbortSignal,
    modelId?: string,
    opts?: AgentRouterCallOptions,
  ): AsyncGenerator<string, void, unknown> {
    if (this.isLocalOnlyMode) throw new Error('Cloud providers disabled in local-only mode');
    this.assertOutboundScopes('agentrouter', userMessage, imagePaths);
    await this.rateLimiters.agentrouter.acquire();
    const model = agentRouterWireModel(modelId || this.currentModelId);
    if (abortSignal?.aborted) return;

    if (agentRouterProtocolFor(model) === 'anthropic') {
      const client = this.agentrouterAnthropicClient;
      if (!client) throw new Error('AgentRouter client not initialized');
      const content = await this.buildFluxionAnthropicContent(userMessage, imagePaths);
      // System as a plain STRING, no cache_control blocks — the reason
      // buildFluxionAnthropicRequest gives: a relay pools upstream accounts per
      // request, so prompt caching cannot be relied on to engage.
      const request: any = {
        model,
        ...this.agentRouterAnthropicParams(model, opts),
        ...(systemPrompt ? { system: systemPrompt } : {}),
        messages: [{ role: 'user' as const, content }],
      };
      const stream = client.messages.stream(request);
      const onAbort = () => { try { stream.abort(); } catch {} };
      abortSignal?.addEventListener('abort', onAbort, { once: true });
      let stopReason: unknown;
      let sawText = false;
      try {
        for await (const event of stream) {
          if (abortSignal?.aborted) return;
          if (event.type === 'content_block_delta' && (event as any).delta?.type === 'text_delta') {
            if ((event as any).delta.text) sawText = true;
            yield (event as any).delta.text;
          } else if (event.type === 'message_delta') {
            stopReason = (event as any).delta?.stop_reason;
          }
        }
      } catch (e: any) {
        if (abortSignal?.aborted) return;
        throw agentRouterError(e, model);
      } finally {
        abortSignal?.removeEventListener('abort', onAbort);
      }
      // Outside the catch, so agentRouterError does not rewrite it: the rotation reads claudeStopReason.
      const stopped = claudeStopReasonError('AgentRouter', model, stopReason, sawText);
      if (stopped) throw stopped;
      return;
    }

    if (agentRouterProtocolFor(model) === 'responses') {
      yield* this.streamAgentRouterResponses(model, userMessage, systemPrompt, imagePaths, abortSignal, opts);
      return;
    }

    const client = this.agentrouterOpenAIClient;
    if (!client) throw new Error('AgentRouter client not initialized');
    const messages = await this.buildOpenRouterMessages(userMessage, systemPrompt, imagePaths);
    let stream: any;
    try {
      stream = await client.chat.completions.create(
        { model, messages, stream: true, ...this.agentRouterOpenAIParams(model, opts, [systemPrompt, userMessage, (imagePaths ?? []).join('|')]) } as any,
        { signal: abortSignal, ...sdkRetryOptions(abortSignal) },
      );
    } catch (e: any) {
      if (abortSignal?.aborted) return;
      throw agentRouterError(e, model);
    }
    try {
      for await (const chunk of stream) {
        if (abortSignal?.aborted) return;
        // AgentRouter sends literal `data: null` events (two per DeepSeek
        // answer, measured), which the SDK yields as null. Skip them BEFORE
        // anything reads a field, or the answer dies with a TypeError halfway.
        if (!chunk) continue;
        this.assertNoAgentRouterStreamError(chunk, model);
        const piece = chunk.choices?.[0]?.delta?.content;
        if (piece) yield piece;
      }
    } catch (e: any) {
      if (abortSignal?.aborted) return;
      throw agentRouterError(e, model);
    } finally {
      if (abortSignal?.aborted && typeof stream?.abort === 'function') stream.abort();
      if (abortSignal?.aborted && typeof stream?.controller?.abort === 'function') stream.controller.abort();
    }
  }

  /**
   * Responses API parameters for an AgentRouter GPT model: streamWithOpenai's
   * output cap (getOpenAiMaxOutput), reasoning as low as the model was measured
   * to accept (agentRouterReasoningEffort), no temperature or seed (reasoning
   * models refuse non-default sampling). The fast seam's 256 is raised to 512
   * for the hidden reasoning tokens, as agentRouterOpenAIParams does.
   */
  private agentRouterResponsesParams(model: string, opts?: AgentRouterCallOptions): Record<string, unknown> {
    return {
      max_output_tokens: opts?.maxTokens ? Math.max(opts.maxTokens, 512) : getOpenAiMaxOutput(model, MAX_OUTPUT_TOKENS),
      reasoning: { effort: agentRouterReasoningEffort(model) },
    };
  }

  /**
   * AgentRouter GPT over the OpenAI Responses API (`/v1/responses`), the only
   * route those models accept since 2026-10 (agentRouter.ts fact 8). The system
   * prompt travels as `instructions`, images as `input_image` data URLs, and
   * `store: false` keeps the turn off the gateway's response store, as the
   * Codex backend request does. Text arrives as `response.output_text.delta`;
   * an in-band `response.failed` (a rate limit lands there, measured) is
   * explained like every other AgentRouter error.
   */
  private async * streamAgentRouterResponses(
    model: string,
    userMessage: string,
    systemPrompt: string | undefined,
    imagePaths: string[] | undefined,
    abortSignal: AbortSignal | undefined,
    opts: AgentRouterCallOptions | undefined,
  ): AsyncGenerator<string, void, unknown> {
    const client = this.agentrouterOpenAIClient;
    if (!client) throw new Error('AgentRouter client not initialized');
    const imageParts = imagePaths?.length ? await this.buildOpenAiImageParts(imagePaths) : [];
    const content = imageParts.length
      ? [{ type: 'input_text', text: userMessage }, ...imageParts.map((p: any) => ({ type: 'input_image', image_url: p.image_url.url, detail: 'auto' }))]
      : userMessage;
    let stream: any;
    try {
      stream = await client.responses.create(
        {
          model,
          stream: true,
          store: false,
          ...(systemPrompt ? { instructions: systemPrompt } : {}),
          input: [{ role: 'user', content }],
          ...this.agentRouterResponsesParams(model, opts),
        } as any,
        { signal: abortSignal },
      );
    } catch (e: any) {
      if (abortSignal?.aborted) return;
      throw agentRouterError(e, model);
    }
    try {
      for await (const event of stream) {
        if (abortSignal?.aborted) return;
        // Same `data: null` guard as the Chat Completions branch.
        if (!event) continue;
        if (event.type === 'response.output_text.delta') {
          if (typeof event.delta === 'string' && event.delta) yield event.delta;
          continue;
        }
        if (event.type === 'response.failed' || event.type === 'error') {
          const error = event.response?.error ?? event.error ?? event;
          throw agentRouterError(Object.assign(new Error(String(error?.message || 'gateway failed mid-stream')), { error }), model);
        }
      }
    } catch (e: any) {
      if (abortSignal?.aborted) return;
      throw e?.agentRouter ? e : agentRouterError(e, model);
    } finally {
      if (abortSignal?.aborted && typeof stream?.controller?.abort === 'function') stream.controller.abort();
    }
  }

  // ── OpenCode ──────────────────────────────────────────────────────────────
  //
  // ONE key, FOUR protocols. `streamWithOpencode` resolves which one serves the
  // selected model (the catalogue is the authority) and delegates to exactly one
  // adapter. Everything below this point is provider-shaped, not protocol-shaped:
  // each adapter yields plain text and never surfaces `reasoning_content`.

  /** The output ceiling to ask for: the catalogue's per-model limit, held to the
   *  app's shared cap. Unknown models get the shared cap and the adapters retry
   *  without it if the server says the model's ceiling is lower. */
  private opencodeOutputCap(meta?: OpencodeModelMeta): number {
    const cap = Number(meta?.outputTokens);
    if (!Number.isFinite(cap) || cap <= 0) return OPENCODE_MAX_OUTPUT_TOKENS;
    return Math.max(256, Math.min(Math.floor(cap), OPENCODE_MAX_OUTPUT_TOKENS));
  }

  /** Usage + real dollar cost, when OpenCode reports it. Never logs the prompt. */
  private recordOpencodeUsage(usage: any): void {
    if (!usage || typeof usage !== 'object') return;
    const oc = usage.opencode;
    if (!oc && usage.cost === undefined) return;
    console.log('[OpenCode] usage', {
      cost: usage.cost,
      billing: oc?.billing_source,
      listCost: oc?.list_cost,
      input: oc?.tokens?.input,
      output: oc?.tokens?.output,
      reasoning: oc?.tokens?.reasoning,
      cacheRead: oc?.tokens?.cache_read,
    });
  }

  /**
   * Make the request, correcting ONE parameter per attempt when the model
   * rejects it: the reasoning setting, then the output cap. Each correction is
   * tried at most once; any other failure is real and is explained once.
   *
   * Classification reads the RAW error — the provider's own words — and only
   * then is it turned into the sentence a user sees. Humanising first is how
   * this used to fail: the friendly text no longer said `max_tokens`, so the
   * cap correction could never fire.
   *
   * Why it exists at all: `capabilities.reasoning` and `limit.output` are
   * per-model, and a stale catalogue (or a model added since the last fetch) is
   * exactly when the app would send a parameter the model refuses. A hard 400
   * on the interactive stream is far worse than one extra round-trip.
   */
  private async opencodeCreateWithFallback<T>(
    label: string,
    model: string,
    opts: { reasoning: boolean; capCorrectable: boolean },
    abortSignal: AbortSignal | undefined,
    create: (shape: { reasoning: boolean; capped: boolean }) => Promise<T>,
  ): Promise<T> {
    let reasoning = opts.reasoning;
    let capped = true;
    for (;;) {
      try {
        return await create({ reasoning, capped });
      } catch (e: any) {
        if (abortSignal?.aborted) {
          // A cancelled turn is neither a rejection to correct nor a failure to explain.
          throw e;
        }
        if (reasoning && opencodeRejectsReasoning(e, model)) {
          reasoning = false;
          console.warn(`[OpenCode] ${label} rejected the reasoning setting; retrying without it`);
          continue;
        }
        if (capped && opts.capCorrectable && opencodeRejectsOutputCap(e, model)) {
          capped = false;
          console.warn(`[OpenCode] ${label} rejected the output cap; retrying without it`);
          continue;
        }
        throw opencodeError(e, model);
      }
    }
  }

  private async * streamWithOpencode(
    userMessage: string,
    systemPrompt?: string,
    imagePaths?: string[],
    abortSignal?: AbortSignal,
    modelId?: string,
  ): AsyncGenerator<string, void, unknown> {
    if (this.isLocalOnlyMode) throw new Error('Cloud providers disabled in local-only mode');
    if (!this.hasOpencodeCredential()) throw new Error('OpenCode client not initialized');
    this.assertOutboundScopes('opencode', userMessage, imagePaths);
    await this.rateLimiters.opencode.acquire();

    const routed = modelId || this.currentModelId;
    const model = this.opencodeWireModel(routed);
    const meta = this.opencodeMetaFor(model);

    // Adapter-level backstop. The vision chain and Direct Assist already gate
    // on the catalogue; if either ever forgets, a model the catalogue marks
    // text-only must not receive pixels — it answers HTTP 200 without reading
    // them, which is a confident blind answer rather than an error.
    const usableImages = imagePaths?.length && meta && meta.vision === false
      ? undefined
      : imagePaths;

    // Pay-as-you-go and Go are separate routes for the same id. Which one this
    // key may use is the usage endpoint's answer (opencodeGoAccess), not a
    // guess from a chat error. A refusal that suggests that answer went stale
    // triggers ONE re-read, and only that answer decides whether to try the
    // other route. Never after anything was shown: a half-streamed answer is
    // never restarted elsewhere.
    const keyAtStart = this.opencodeApiKey;
    // Unknown Go access with a choice of routes (first turn before any
    // catalogue fetch, or the endpoint was unreadable then): ask before
    // sending, so the order never rests on how Go happens to refuse a key it
    // does not cover. One GET, shared and cached by refreshOpencodeGoAccess.
    let reread = false;
    if (this.opencodeGoAccessNow() === 'unknown' && (meta?.goRoute || meta?.goOnly || /\/inference\/go\//.test(meta?.baseUrl || ''))) {
      reread = true;
      await this.refreshOpencodeGoAccess(keyAtStart);
      if (abortSignal?.aborted) return;
    }
    const candidates = opencodeRoutes(model, meta, this.opencodeGoAccessNow());
    let route: OpencodeRouteChoice | undefined = candidates[0];
    const tried = new Set<'payg' | 'go'>();
    let paygError: any = null;
    while (route) {
      tried.add(route.kind);
      if (tried.size > 1) await this.rateLimiters.opencode.acquire();
      const routeMeta = meta ? opencodeMetaForRoute(meta, route) : undefined;
      const family: OpencodeApiFamily = meta ? route.api : resolveOpencodeFamily(model);
      let yielded = false;
      try {
        for await (const chunk of this.openOpencodeAdapter(family, model, userMessage, systemPrompt, usableImages, abortSignal, routeMeta)) {
          yielded = true;
          yield chunk;
        }
        return;
      } catch (e: any) {
        if (yielded || abortSignal?.aborted) throw e;
        if (route.kind === 'payg') paygError = e;
        const otherKind: 'payg' | 'go' = route.kind === 'go' ? 'payg' : 'go';
        const other: OpencodeRouteChoice | undefined = tried.has(otherKind) ? undefined : candidates.find((c) => c.kind === otherKind);
        const suspicious = route.kind === 'go' ? opencodeGoRefused(e, model) : opencodePaygWantsGo(e, model);
        if (!suspicious) throw e;

        let access = this.opencodeGoAccessNow();
        if (!reread) {
          reread = true;
          const fresh = await this.refreshOpencodeGoAccess(keyAtStart);
          if (fresh !== 'unknown') access = fresh;
          if (abortSignal?.aborted) return;
        }

        if (route.kind === 'go') {
          // A key with Go is never moved onto pay-as-you-go credits by us: the
          // refusal is about this model or a limit, and OpenCode's Extra Usage
          // setting is what decides overflow billing.
          if (access === 'yes') throw e;
          if (other) {
            console.warn(`[OpenCode] ${model}: Go refused this key (Go access: ${access}); using pay-as-you-go`);
            route = other;
            continue;
          }
          if (meta?.goOnly && access === 'no' && !paygError) throw opencodeGoOnlyError(e, model);
          // Both routes refused: the pay-as-you-go reason (usually balance) is
          // the one the user can act on.
          throw paygError ?? e;
        }

        // Pay-as-you-go asked for Go. Only worth it when the key may have Go.
        if (access === 'no' || !other) throw e;
        console.warn(`[OpenCode] ${model}: pay-as-you-go refused a Go key (Go access: ${access}); using the Go route`);
        route = other;
      }
    }
  }

  private openOpencodeAdapter(
    family: OpencodeApiFamily,
    model: string,
    userMessage: string,
    systemPrompt: string | undefined,
    imagePaths: string[] | undefined,
    abortSignal: AbortSignal | undefined,
    meta: OpencodeModelMeta | undefined,
  ): AsyncGenerator<string, void, unknown> {
    switch (family) {
      case 'messages': return this.streamOpencodeMessages(model, userMessage, systemPrompt, imagePaths, abortSignal, meta);
      case 'responses': return this.streamOpencodeResponses(model, userMessage, systemPrompt, imagePaths, abortSignal, meta);
      case 'generate-content': return this.streamOpencodeGenerateContent(model, userMessage, systemPrompt, imagePaths, abortSignal, meta);
      default: return this.streamOpencodeChatCompletions(model, userMessage, systemPrompt, imagePaths, abortSignal, meta);
    }
  }

  private async * streamOpencodeChatCompletions(
    model: string,
    userMessage: string,
    systemPrompt: string | undefined,
    imagePaths: string[] | undefined,
    abortSignal: AbortSignal | undefined,
    meta: OpencodeModelMeta | undefined,
  ): AsyncGenerator<string, void, unknown> {
    const client = this.opencodeOpenAIFor(meta?.baseUrl);
    if (!client) throw new Error('OpenCode client not initialized');

    const messages: any[] = [];
    if (systemPrompt) messages.push({ role: 'system', content: systemPrompt });
    if (imagePaths?.length) {
      const parts = await this.buildOpenAiImageParts(imagePaths);
      const content: any[] = [{ type: 'text', text: userMessage }, ...parts];
      messages.push({ role: 'user', content });
    } else {
      messages.push({ role: 'user', content: userMessage });
    }

    const effort = opencodeFastReasoningEffort(meta);
    const cap = this.opencodeOutputCap(meta);
    let stream: any;
    try {
      stream = await this.opencodeCreateWithFallback('chat-completions', model, { reasoning: !!effort, capCorrectable: true }, abortSignal, async ({ reasoning, capped }) => {
        const request: any = {
          model,
          messages,
          stream: true,
          // The documented way to get the final usage/cost chunk.
          stream_options: { include_usage: true },
          ...(capped ? { max_tokens: cap } : {}),
          ...(reasoning && effort ? { reasoning_effort: effort } : {}),
        };
        require('./llm/providerPayloadCapture').captureProviderPayload({
          provider: 'opencode', classification: 'sdk_request_object_before_serialization', payload: request,
        });
        return await client.chat.completions.create(request, { signal: abortSignal, ...sdkRetryOptions(abortSignal) }) as any;
      });
    } catch (e: any) {
      if (abortSignal?.aborted) return;
      throw e;
    }

    let emitted = false;
    try {
      for await (const chunk of stream) {
        if (abortSignal?.aborted) return;
        if (!chunk) continue;
        // Read `content` ONLY. Reasoning models put their hidden pass in
        // `delta.reasoning_content` (the catalogue states the field), and
        // yielding it would show the user the model thinking.
        const content = chunk.choices?.[0]?.delta?.content;
        if (typeof content === 'string' && content) {
          emitted = true;
          yield content;
        }
        this.recordOpencodeUsage(chunk?.usage);
      }
    } catch (e: any) {
      if (abortSignal?.aborted) return;
      throw opencodeError(e, model);
    } finally {
      if (abortSignal?.aborted && typeof (stream as any)?.abort === 'function') (stream as any).abort();
    }

    if (!emitted && !abortSignal?.aborted) {
      throw opencodeError(new Error(OPENCODE_EMPTY_ANSWER), model);
    }
  }

  private async * streamOpencodeResponses(
    model: string,
    userMessage: string,
    systemPrompt: string | undefined,
    imagePaths: string[] | undefined,
    abortSignal: AbortSignal | undefined,
    meta: OpencodeModelMeta | undefined,
  ): AsyncGenerator<string, void, unknown> {
    const client = this.opencodeOpenAIFor(meta?.baseUrl);
    if (!client) throw new Error('OpenCode client not initialized');

    const imageParts: Array<{ mimeType: string; data: string }> = [];
    if (imagePaths?.length) {
      for (const p of imagePaths) {
        if (!fs.existsSync(p)) {
          console.warn('[LLMHelper] image no longer on disk, sending the turn without it:', p);
          continue;
        }
        imageParts.push(await this.processImage(p));
      }
    }
    const content: any = imageParts.length
      ? [
        { type: 'input_text', text: userMessage },
        ...imageParts.map((i) => ({ type: 'input_image', image_url: `data:${i.mimeType};base64,${i.data}`, detail: 'auto' })),
      ]
      : userMessage;

    const effort = opencodeFastReasoningEffort(meta);
    const cap = this.opencodeOutputCap(meta);
    let stream: any;
    try {
      stream = await this.opencodeCreateWithFallback('responses', model, { reasoning: !!effort, capCorrectable: true }, abortSignal, async ({ reasoning, capped }) => {
        const request: any = {
          model,
          stream: true,
          // Keep the turn off OpenCode's response store, as the Codex backend and
          // the AgentRouter Responses path already do.
          store: false,
          ...(systemPrompt ? { instructions: systemPrompt } : {}),
          input: [{ role: 'user', content }],
          ...(capped ? { max_output_tokens: cap } : {}),
          ...(reasoning && effort ? { reasoning: { effort } } : {}),
        };
        require('./llm/providerPayloadCapture').captureProviderPayload({
          provider: 'opencode', classification: 'sdk_request_object_before_serialization', payload: request,
        });
        return await client.responses.create(request, { signal: abortSignal, ...sdkRetryOptions(abortSignal) }) as any;
      });
    } catch (e: any) {
      if (abortSignal?.aborted) return;
      throw e;
    }

    let emitted = false;
    try {
      for await (const event of stream) {
        if (abortSignal?.aborted) return;
        if (!event) continue;
        if (event.type === 'response.output_text.delta') {
          if (typeof event.delta === 'string' && event.delta) {
            emitted = true;
            yield event.delta;
          }
          continue;
        }
        if (event.type === 'response.completed') {
          this.recordOpencodeUsage(event.response?.usage);
          continue;
        }
        if (event.type === 'response.failed' || event.type === 'error') {
          const error = event.response?.error ?? event.error ?? event;
          throw opencodeError(Object.assign(new Error(String(error?.message || 'OpenCode failed mid-stream')), { error }), model);
        }
      }
    } catch (e: any) {
      if (abortSignal?.aborted) return;
      throw (e as any)?.provider === 'opencode' ? e : opencodeError(e, model);
    } finally {
      if (abortSignal?.aborted && typeof (stream as any)?.controller?.abort === 'function') {
        (stream as any).controller.abort();
      }
    }

    if (!emitted && !abortSignal?.aborted) {
      throw opencodeError(new Error(OPENCODE_EMPTY_ANSWER), model);
    }
  }

  private async * streamOpencodeMessages(
    model: string,
    userMessage: string,
    systemPrompt: string | undefined,
    imagePaths: string[] | undefined,
    abortSignal: AbortSignal | undefined,
    meta: OpencodeModelMeta | undefined,
  ): AsyncGenerator<string, void, unknown> {
    const client = this.opencodeAnthropicFor(meta?.baseUrl);
    if (!client) throw new Error('OpenCode client not initialized');

    const blocks: any[] = [];
    if (imagePaths?.length) {
      for (const p of imagePaths) {
        if (!fs.existsSync(p)) {
          console.warn('[LLMHelper] image no longer on disk, sending the turn without it:', p);
          continue;
        }
        const { mimeType, data } = await this.processImage(p);
        blocks.push({
          type: 'image',
          source: { type: 'base64', media_type: mimeType, data },
        });
      }
    }
    blocks.push({ type: 'text', text: userMessage });

    // `max_tokens` is REQUIRED by the Messages API. The catalogue's ceiling is
    // capped by the same per-model Claude table the direct Anthropic path uses,
    // which falls back to a safe 8192 for an unknown id (e.g. OpenCode's Qwen
    // models on the Messages protocol).
    const cap = Math.min(this.getClaudeMaxOutput(model), this.opencodeOutputCap(meta));
    // A rejected cap cannot be DROPPED here (the field is required), so the
    // correction lowers it — and only when that actually changes the request.
    const floor = Math.min(cap, OPENCODE_MESSAGES_FALLBACK_TOKENS);

    let stream: any;
    try {
      stream = await this.opencodeCreateWithFallback('messages', model, { reasoning: false, capCorrectable: floor < cap }, abortSignal, async ({ capped }) => {
        const request: any = {
          model,
          max_tokens: capped ? cap : floor,
          stream: true,
          ...(systemPrompt ? { system: systemPrompt } : {}),
          messages: [{ role: 'user', content: blocks.length > 1 ? blocks : userMessage }],
        };
        require('./llm/providerPayloadCapture').captureProviderPayload({
          provider: 'opencode', classification: 'sdk_request_object_before_serialization', payload: request,
        });
        return await client.messages.create(request, { signal: abortSignal, ...sdkRetryOptions(abortSignal) }) as any;
      });
    } catch (e: any) {
      if (abortSignal?.aborted) return;
      throw e;
    }

    let emitted = false;
    try {
      for await (const event of stream) {
        if (abortSignal?.aborted) return;
        if (!event) continue;
        if (event.type === 'content_block_delta') {
          const text = event.delta?.type === 'text_delta' ? event.delta.text : '';
          if (typeof text === 'string' && text) {
            emitted = true;
            yield text;
          }
          continue;
        }
        if (event.type === 'message_delta') {
          this.recordOpencodeUsage(event.usage);
          continue;
        }
        if (event.type === 'error') {
          throw opencodeError(Object.assign(new Error(String(event.error?.message || 'OpenCode failed mid-stream')), { error: event.error }), model);
        }
      }
    } catch (e: any) {
      if (abortSignal?.aborted) return;
      throw (e as any)?.provider === 'opencode' ? e : opencodeError(e, model);
    } finally {
      if (abortSignal?.aborted && typeof (stream as any)?.abort === 'function') (stream as any).abort();
    }

    if (!emitted && !abortSignal?.aborted) {
      throw opencodeError(new Error(OPENCODE_EMPTY_ANSWER), model);
    }
  }

  /**
   * Gemini's generateContent, called with raw fetch.
   *
   * The JS SDK's `httpOptions.baseUrl` + `apiVersion` combination is
   * undocumented in the version pinned here, and guessing wrong produces a 404
   * that reads exactly like a bad key. The payload this app needs is small (text
   * + inline images, no tools, no schema), so a ~90-line SSE reader is cheaper
   * than the ambiguity — and it is testable against a fake fetch.
   */
  private async * streamOpencodeGenerateContent(
    model: string,
    userMessage: string,
    systemPrompt: string | undefined,
    imagePaths: string[] | undefined,
    abortSignal: AbortSignal | undefined,
    meta: OpencodeModelMeta | undefined,
  ): AsyncGenerator<string, void, unknown> {
    if (!this.opencodeApiKey) throw new Error('OpenCode client not initialized');

    const parts: any[] = [{ text: userMessage }];
    if (imagePaths?.length) {
      for (const p of imagePaths) {
        if (!fs.existsSync(p)) {
          console.warn('[LLMHelper] image no longer on disk, sending the turn without it:', p);
          continue;
        }
        const { mimeType, data } = await this.processImage(p);
        parts.push({ inlineData: { mimeType, data } });
      }
    }

    const cap = this.opencodeOutputCap(meta);
    const base = (meta?.baseUrl || OPENCODE_GOOGLE_BASE).replace(/\/+$/, '');
    const url = `${base}/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`;

    // One controller for the whole call, so the caller's abort reaches whichever
    // attempt is in flight.
    const controller = new AbortController();
    const onCallerAbort = () => {
      try { controller.abort(abortSignal?.reason); } catch { /* already aborted */ }
    };
    abortSignal?.addEventListener('abort', onCallerAbort, { once: true });

    let resp: Response;
    try {
      resp = await this.opencodeCreateWithFallback('generate-content', model, { reasoning: false, capCorrectable: true }, abortSignal, async ({ capped }) => {
        const body: any = {
          contents: [{ role: 'user', parts }],
          // Optional on this protocol, so the cap correction can drop it.
          ...(capped ? { generationConfig: { maxOutputTokens: cap } } : {}),
        };
        if (systemPrompt) body.systemInstruction = { parts: [{ text: systemPrompt }] };
        const serializedBody = JSON.stringify(body);
        require('./llm/providerPayloadCapture').captureProviderPayload({
          provider: 'opencode',
          classification: 'exact_serialized_provider_payload',
          payload: body,
          serializedPayload: serializedBody,
        });

        // Connect-phase bound only. An AbortSignal.timeout would kill the WHOLE
        // stream at that mark, which is the bug streamWithNatively documents.
        const connectTimer = setTimeout(() => controller.abort(new Error('OpenCode connect timeout')), 15_000);
        let attempt: Response;
        try {
          attempt = await fetch(url, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${this.opencodeApiKey}`,
              // Go refuses a request without this; paid ignores it.
              'x-opencode-session': this.opencodeSessionHeader(),
              'User-Agent': this.opencodeUserAgent(),
            },
            body: serializedBody,
            signal: controller.signal,
          });
        } finally {
          clearTimeout(connectTimer);
        }
        if (!attempt.ok) {
          let text = '';
          try { text = await attempt.text(); } catch { /* body may be empty */ }
          // Raw, not humanised: the correction must read Gemini's own words
          // (`maxOutputTokens`) before anything turns them into a sentence.
          throw Object.assign(new Error(text || `OpenCode returned ${attempt.status}`), { status: attempt.status });
        }
        return attempt;
      });
    } catch (e: any) {
      abortSignal?.removeEventListener('abort', onCallerAbort);
      if (abortSignal?.aborted) return;
      throw e;
    }

    const reader = resp.body?.getReader();
    if (!reader) {
      abortSignal?.removeEventListener('abort', onCallerAbort);
      throw opencodeError(new Error('OpenCode returned no response body'), model);
    }

    const decoder = new TextDecoder();
    let buffer = '';
    let emitted = false;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let newline: number;
        while ((newline = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, newline).replace(/\r$/, '');
          buffer = buffer.slice(newline + 1);
          if (!line.startsWith('data:')) continue;
          const payload = line.slice('data:'.length).trim();
          if (!payload || payload === '[DONE]') continue;
          let json: any;
          try { json = JSON.parse(payload); } catch { continue; }
          this.recordOpencodeUsage(json?.usageMetadata);
          if (json?.promptFeedback?.blockReason) {
            throw opencodeError(new Error(`OpenCode blocked the prompt (${json.promptFeedback.blockReason})`), model);
          }
          const candidate = json?.candidates?.[0];
          for (const part of candidate?.content?.parts || []) {
            if (typeof part?.text === 'string' && part.text) {
              emitted = true;
              yield part.text;
            }
          }
        }
      }
    } catch (e: any) {
      if (abortSignal?.aborted) return;
      throw (e as any)?.provider === 'opencode' ? e : opencodeError(e, model);
    } finally {
      abortSignal?.removeEventListener('abort', onCallerAbort);
      try { reader.cancel().catch(() => { /* already torn down */ }); } catch { }
    }

    if (!emitted && !abortSignal?.aborted) {
      throw opencodeError(new Error(OPENCODE_EMPTY_ANSWER), model);
    }
  }

  /**
   * Blocking OpenCode generation.
   *
   * Drains the streaming adapter rather than implementing a second, non-streaming
   * request shape for each of the four protocols. ONE code path cannot drift:
   * the blocking callers (meeting notes, extraction, the judge) see exactly the
   * request and error handling the live answers do.
   */
  private async generateWithOpencode(
    userMessage: string,
    systemPrompt?: string,
    imagePaths?: string[],
  ): Promise<string> {
    let text = '';
    for await (const chunk of this.streamWithOpencode(userMessage, systemPrompt, imagePaths)) {
      text += chunk;
    }
    return text;
  }

  // The handler for cURL requests
  public async chatWithCurl(userMessage: string, systemPrompt?: string, imagePath?: string): Promise<string> {
    if (!this.activeCurlProvider) throw new Error("No cURL provider active");
    this.assertOutboundScopes('custom_curl', userMessage, imagePath ? [imagePath] : undefined);

    const { curlCommand, responsePath } = this.activeCurlProvider;

    // 1. Parse cURL to config object
    // @ts-ignore
    const curlConfig = curl2Json(curlCommand);

    // 2. Prepare Image (if any)
    //
    // Same optimizer the other two executors use. This lane was left on the raw
    // read when the 2026-07-19 fix landed, so it still carried the multi-megabyte
    // PNG that produced HTTP 400s (see CustomProviderScreenshotSize2026_07_19).
    // imageTypePath tracks the ENCODED file so the declared mime matches the
    // bytes — the optimizer emits JPEG from a .png screenshot.
    let base64Image = "";
    let imageTypePath = imagePath;
    if (imagePath) {
      try {
        const optimized = await getImageOptimizer().optimize(imagePath, {
          profile: this.imageProfileFor('balanced', userMessage?.length ?? 0),
          provider: 'custom',
          cacheKey: imagePath,
        });
        base64Image = await getImageOptimizer().getBase64(optimized);
        imageTypePath = optimized.path;
      } catch (e) {
        console.warn("[LLMHelper] chatWithCurl: image optimization failed, falling back to raw read:", e);
        try {
          const imageData = await fs.promises.readFile(imagePath);
          base64Image = imageData.toString("base64");
          imageTypePath = imagePath;
        } catch (e2) {
          console.warn("[LLMHelper] chatWithCurl: failed to read image:", e2);
        }
      }
    }

    // 3. Prepare Variables
    // We combine System Prompt + User Message into {{TEXT}} for simplicity in raw mode.
    const fullPrompt = systemPrompt ? `${systemPrompt}\n\n${userMessage}` : userMessage;

    const variables = {
      // Raw, NOT pre-escaped. curl2Json parses `-d` into a JS OBJECT, and axios
      // JSON-serializes that object on the way out — so escaping here produced
      // DOUBLE escaping: a prompt containing `"for"` and a newline reached the
      // model as the literal characters \" and \n. Serialization is the
      // serializer's job; the value goes in as the user wrote it.
      TEXT: fullPrompt,
      IMAGE_BASE64: base64Image,
    };

    // 4. Inject Variables into URL, Headers, and Body
    // One helper for all three executors: the body keeps the raw values it
    // needs, while the URL is percent-encoded and header values have control
    // characters stripped. See applyCurlVariables.
    const { url, headers, data: _sub } = applyCurlVariables(curlConfig, variables);
    let data = _sub;

    // 4a. Auto-upgrade last user message to multimodal content array when an image is present.
    //     imageTypePath — not imagePath — so the declared mime matches the bytes.
    if (base64Image && imageTypePath) {
      data = injectImageIntoMessages(data, base64Image, imageTypePath);
    }

    // 4b. NO validateUrlForSsrf here — deliberately, and this is a behavior
    //     CHANGE from the previous code.
    //
    //     validateUrlForSsrf blocks loopback and RFC-1918. Those are exactly the
    //     hosts a custom provider is MEANT to reach: Ollama on 127.0.0.1, LM
    //     Studio on the LAN, llama.cpp on localhost. customProviderIsLocal()
    //     exists to keep such endpoints working under local-only and
    //     private_vision modes, so this check contradicted the feature — and it
    //     `return`ed the refusal as the ANSWER TEXT, putting "Error: SSRF
    //     protection blocked URL" where the model's reply belongs.
    //
    //     The classic SSRF threat model does not apply: the URL is not attacker
    //     -supplied, it is the local user's own configuration, typed into their
    //     own Settings, in a desktop app that already runs with their
    //     privileges. The other two executors (executeCustomProvider,
    //     streamWithCustom) have never had this check and reach local endpoints
    //     correctly; this lane is now consistent with them.
    //
    //     Guarding renderer-supplied URLs remains right, and validateUrlForSsrf
    //     is still applied where the URL really is untrusted (STT base URLs).

    // Refuse only cloud/container metadata hosts — see blockedInfrastructureHost
    // for why the old broad SSRF check is deliberately not used here. Thrown, not
    // returned as answer text, so the fallback chain classifies it as a provider
    // failure instead of showing the user an error where the reply belongs.
    {
      const blocked = blockedInfrastructureHost(url);
      if (blocked) throw new Error(`Custom provider endpoint refused: ${blocked}`);
    }

    // 5. Execute
    // Bounded timeout: without it a hung user-configured endpoint stalls the
    // whole session for ~2 min (Node's default socket timeout). 60s is generous
    // for a non-streaming completion while still failing over in bounded time.
    try {
      const templateSource = JSON.stringify(curlConfig.data ?? {});
      const markerIntegrity = /\{\{\s*TEXT\s*\}\}/.test(templateSource);
      require('./llm/providerPayloadCapture').captureProviderPayload({
        provider: 'raw_curl',
        classification: 'custom_template_expanded_payload',
        payload: data,
        serializedPayload: (() => { try { return JSON.stringify(data); } catch { return undefined; } })(),
        markerIntegrity,
      });
      const response = await axios({
        method: curlConfig.method || 'POST',
        url: url,
        headers: headers,
        data: data,
        timeout: 60_000,
        // The URL above is the only destination that passed the SSRF policy.
        // Never replay the prompt, credentials, or image body to an unchecked
        // redirect target.
        maxRedirects: 0,
      });

      // 6. Extract Answer
      // If user didn't specify a path, try to guess or dump string
      if (!responsePath) return JSON.stringify(response.data);

      const answer = getByPath(response.data, responsePath);

      if (typeof answer === 'string') return flattenStructuredJsonAnswer(answer) ?? answer;
      return JSON.stringify(answer); // Fallback if they pointed to an object

    } catch (error: any) {
      console.error("[LLMHelper] cURL Execution Error:", error.message);
      return `Error: ${error.message}`;
    }
  }

  /**
   * One usage line per native Claude call: model, stop_reason and tokens by
   * billing class. Metadata only, never prompt or answer text. This is what the
   * effort sweep and the cache-floor change are measured from.
   */
  private logClaudeUsage(route: string, model: string, message: any): void {
    const u = message?.usage ?? {};
    console.log(`[LLMHelper] Claude usage ${JSON.stringify({ route, model, stop: message?.stop_reason ?? null, input: u.input_tokens ?? 0, cacheWrite: u.cache_creation_input_tokens ?? 0, cacheRead: u.cache_read_input_tokens ?? 0, output: u.output_tokens ?? 0 })}`);
  }

  /**
   * Non-streaming Claude generation with proper system/user separation
   */
  private async generateWithClaude(userMessage: string, systemPrompt?: string, imagePaths?: string[], modelId?: string, circuitKey?: string): Promise<string> {
    if (this.isLocalOnlyMode) throw new Error("Cloud providers disabled in local-only mode");
    if (!this.claudeClient) throw new Error("Claude client not initialized");
    // Was MISSING entirely — this method accepts imagePaths and builds base64
    // `image` blocks, and a review drove a screenshot through it to the
    // Anthropic SDK under private_vision. Same position as generateWithOpenai.
    this.assertOutboundScopes('claude', userMessage, imagePaths);

    await this.rateLimiters.claude.acquire();

    // Use explicit override, then current model if it's Claude, else stable fallback
    const model = modelId || (this.isClaudeModel(this.cloudSelectionId()) ? this.cloudSelectionId() : CLAUDE_MODEL);

    const content: any[] = [];
    if (imagePaths?.length) {
      for (const p of imagePaths) {
        if (fs.existsSync(p)) {
          const { mimeType, data } = await this.processImage(p);
          content.push({
            type: "image",
            source: {
              type: "base64",
              media_type: mimeType as 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp',
              data,
            }
          });
        }
      }
    }
    content.push({ type: "text", text: userMessage });

    // Use streaming under the hood and accumulate the final message. The Anthropic SDK
    // throws a pre-flight error on non-streaming `messages.create` when max_tokens is large
    // enough that the dynamic timeout exceeds 10 minutes (formula: 60*60*max_tokens/128000s,
    // tripped at max_tokens > ~21333). max_tokens is per-model (see getClaudeMaxOutput);
    // streaming sidesteps the SDK gate regardless of ceiling.
    const request = {
      model,
      max_tokens: this.getClaudeMaxOutput(model),
      // Thinking off up front, for low TTFT, in the form this model accepts —
      // Opus 5.5, Sonnet 5.5 and Fable 400 on `disabled` (claudeThinkingParam).
      // The cast: the installed SDK's types predate `between_tools`.
      ...(claudeThinkingParam(model) as { thinking?: { type: 'disabled' } }),
      // Where thinking can't be turned off, low effort keeps it short (claudeLowLatencyEffort).
      ...claudeLowLatencyEffort(model),
      // CACHE BOUNDARY: system blocks are static; dynamic content lives in `messages` only.
      ...(systemPrompt ? { system: this.buildClaudeSystemBlocks(systemPrompt, model) } : {}),
      messages: [{ role: "user" as const, content }],
    };
    require('./llm/providerPayloadCapture').captureProviderPayload({
      provider: 'claude', classification: 'sdk_request_object_before_serialization', payload: request,
    });
    const response = await this.withTimeout(
      this.withRetry(async () => {
        const stream = this.claudeClient!.messages.stream(request);
        return await stream.finalMessage();
      }, 3, circuitKey),
      120000,
      `Claude (${model})`
    );

    // One-time confirmation that cache_control is actually engaging. If this
    // line never fires for a session, the static body is below the model's
    // per-prompt minimum and we're paying full input price every turn.
    if (!this._claudeCacheFirstHitLogged) {
      const usage: any = (response as any).usage;
      const cacheRead = usage?.cache_read_input_tokens || 0;
      const cacheCreate = usage?.cache_creation_input_tokens || 0;
      if (cacheRead > 0) {
        console.log(`[LLMHelper] Claude prompt cache HIT: ${cacheRead} cached tokens (model=${model}, write=${cacheCreate})`);
        this._claudeCacheFirstHitLogged = true;
      } else if (cacheCreate > 0) {
        console.log(`[LLMHelper] Claude prompt cache WRITE: ${cacheCreate} tokens cached (model=${model}) — subsequent turns should HIT`);
      }
    }

    // A safety decline is an HTTP 200 with stop_reason "refusal" and often no
    // text, and a thinking model can spend max_tokens before writing any. Both
    // used to come back as "" - an empty success. Throw, so the caller's
    // provider rotation answers instead.
    this.logClaudeUsage('generate', model, response);
    const stopReason = (response as any).stop_reason;
    const textBlock = response.content.find((block: any) => block.type === 'text') as any;
    if (stopReason === 'refusal' || (stopReason === 'max_tokens' && !textBlock?.text)) {
      throw Object.assign(new Error(`Claude (${model}) ended with stop_reason ${stopReason} and no usable answer`), { claudeStopReason: stopReason });
    }
    return textBlock?.text || "";
  }

  /**
   * Executes a custom cURL provider defined by the user
   */
  public async executeCustomProvider(
    curlCommand: string,
    combinedMessage: string,
    systemPrompt: string,
    rawUserMessage: string,
    context: string,
    imagePath?: string,
    responsePath?: string,
  ): Promise<string> {
    this.assertOutboundScopes('custom_provider', combinedMessage, imagePath ? [imagePath] : undefined);

    // 1. Parse cURL to JSON object
    const requestConfig = curl2Json(curlCommand);

    // 2. Prepare Image (if any)
    //
    // 2026-07-19 Custom Provider HTTP 400 fix: route the screenshot through
    // getImageOptimizer() so retina-sized PNGs (often 3-15 MB → 4-20 MB after
    // base64) get resized to <=1280px and recompressed as JPEG q85 with a 3.5
    // MB cap. Anthropic rejects images larger than 10 MB base64-encoded, and
    // OpenRouter forwards that rejection as a 400. Falls back to the raw read
    // on optimizer failure so a Sharp crash never blocks a vision request.
    let base64Image = "";
    // The path whose EXTENSION describes the bytes in `base64Image`. The
    // optimizer re-encodes a .png screenshot as JPEG, so handing the original
    // path to injectImageIntoMessages (which derives the mime from it via
    // imageMimeTypeFromPath) declared `data:image/png` over JPEG bytes.
    // OpenAI/Anthropic sniff magic bytes and tolerate that; self-hosted vLLM
    // and llama.cpp decode by the DECLARED type and reject. Track the encoded
    // file instead, and fall back to the source only when optimization failed
    // and the raw bytes really are the original .png.
    let imageTypePath = imagePath;
    if (imagePath) {
      try {
        const optimized = await getImageOptimizer().optimize(imagePath, {
          profile: this.imageProfileFor('balanced', rawUserMessage?.length ?? 0),
          provider: 'custom',
          cacheKey: imagePath,
        });
        base64Image = await getImageOptimizer().getBase64(optimized);
        imageTypePath = optimized.path;
      } catch (e) {
        console.warn(
          "[LLMHelper] executeCustomProvider: image optimization failed, falling back to raw read:",
          e,
        );
        try {
          const imageData = await fs.promises.readFile(imagePath);
          base64Image = imageData.toString("base64");
          imageTypePath = imagePath;
        } catch (e2) {
          console.warn("Failed to read image for Custom Provider:", e2);
        }
      }
    }

    // 3. Prepare Variables
    const variables = {
      TEXT: combinedMessage,             // Deprecated but kept for compat: System + Context + User
      PROMPT: combinedMessage,           // Alias for TEXT
      SYSTEM_PROMPT: systemPrompt,       // Raw System Prompt
      USER_MESSAGE: rawUserMessage,      // Raw User Message
      CONTEXT: context,                  // Raw Context
      IMAGE_BASE64: base64Image,         // Base64 encoded image string
    };

    // 4. Inject Variables into URL, Headers, and Body
    // One helper for all three executors: the body keeps the raw values it
    // needs, while the URL is percent-encoded and header values have control
    // characters stripped. See applyCurlVariables.
    const { url, headers, data: _sub } = applyCurlVariables(requestConfig, variables);
    let body = _sub;

    // 4a. Auto-upgrade last user message to multimodal content array when an image
    //     is present and the body follows the OpenAI messages format.
    //     This is a no-op for non-OpenAI formats and for templates that already
    //     include a proper image_url part, so it is fully backward-compatible.
    //     imageTypePath — not imagePath — so the declared mime matches the bytes.
    if (base64Image && imageTypePath) {
      body = injectImageIntoMessages(body, base64Image, imageTypePath);
    }

    // Refuse only cloud/container metadata hosts — see blockedInfrastructureHost
    // for why the old broad SSRF check is deliberately not used here. Thrown, not
    // returned as answer text, so the fallback chain classifies it as a provider
    // failure instead of showing the user an error where the reply belongs.
    {
      const blocked = blockedInfrastructureHost(url);
      if (blocked) throw new Error(`Custom provider endpoint refused: ${blocked}`);
    }

    // 4b. NO validateUrlForSsrf here — deliberately. It blocks loopback and
    //     RFC-1918, which are exactly the hosts a custom provider exists to
    //     reach: Ollama on 127.0.0.1, LM Studio on the LAN, llama.cpp on
    //     localhost. SSRF protection is for attacker-influenced URLs; this one
    //     is typed into a settings field by the person running the app, so the
    //     metadata-host guard above is the check that still applies.
    //
    //     It came back through the main merge on 2026-09-04 and broke every
    //     local endpoint — 8 CustomProviderWirePayload cases went red with
    //     "SSRF protection blocked URL (Loopback addresses are not allowed)".

    // 5. Execute Fetch (30s timeout — same as RestSTT uploads)
    const customAbort = new AbortController();
    const customTimeout = setTimeout(() => customAbort.abort(), 30_000);
    try {
      const serializedBody = JSON.stringify(body);
      // markerIntegrity reports whether the template actually substituted our
      // placeholders (TEXT/PROMPT/USER_MESSAGE) into the expanded body — a
      // template that never referenced them would silently drop the prompt.
      const templateSource = JSON.stringify(requestConfig.data ?? {});
      const markerIntegrity = /\{\{\s*(TEXT|PROMPT|USER_MESSAGE)\s*\}\}/.test(templateSource);
      require('./llm/providerPayloadCapture').captureProviderPayload({
        provider: 'custom_curl',
        classification: 'custom_template_expanded_payload',
        payload: body,
        serializedPayload: serializedBody,
        markerIntegrity,
      });
      const response = await fetch(url, {
        method: requestConfig.method || 'POST',
        headers: headers,
        body: serializedBody,
        signal: customAbort.signal,
        // Do not replay credentials or generated content to an unchecked URL.
        redirect: 'manual',
      });
      clearTimeout(customTimeout);

      const data = await response.json();
      console.log(`[LLMHelper] Custom Provider response received`, { status: response.status, ok: response.ok });

      if (!response.ok) {
        throw new Error(`Custom Provider HTTP ${response.status}`);
      }

      // 6. Extract Answer — the user's configured responsePath first, then the
      //    shape heuristics. See extractCustomAnswer.
      const extracted = this.extractCustomAnswer(data, responsePath);
      console.log(`[LLMHelper] Custom Provider extracted text length: ${extracted.length}`);
      return extracted;
    } catch (error) {
      clearTimeout(customTimeout);
      console.error("Custom Provider Error:", error);
      throw error;
    }
  }

  /**
   * Resolve the answer text from a custom provider's response.
   *
   * `responsePath` is what the user typed into Settings > AI Providers (e.g.
   * "choices[0].message.content"). It was collected, persisted and rendered
   * back on the provider card, and then never read: the only code that honored
   * it was chatWithCurl, and the BUG-05 merge (ipcHandlers `switch-to-custom-
   * provider`) routes every UI-saved provider into the customProvider lane
   * instead. An endpoint outside the eight shapes below therefore showed the
   * user raw JSON while the UI confirmed it knew exactly where the text lived.
   *
   * The configured path wins when it resolves. A path that MISSES falls through
   * to shape detection rather than surfacing raw JSON, so a stale path degrades
   * to the previous behavior instead of breaking a working provider.
   */
  private extractCustomAnswer(data: any, responsePath?: string, warnOnMiss = true): string {
    if (responsePath) {
      const answer = getByPath(data, responsePath);
      // A path that resolves to an EMPTY string is treated as a miss, not as an
      // answer. It resolves that way routinely — a reasoning model that puts
      // everything in `reasoning_content` leaves `choices[0].message.content`
      // as "" — and before responsePath was honored at all, such a response
      // still produced text via shape detection. Returning '' here would make
      // a working provider start yielding blank answers.
      if (typeof answer === 'string' && answer.length > 0) {
        return flattenStructuredJsonAnswer(answer) ?? answer;
      }
      // A non-string hit is serialized only on the WHOLE-RESPONSE path. On the
      // per-line streaming path this same branch emitted raw JSON straight into
      // the user-visible token stream: a path aimed at the complete body
      // (`choices[0].message.content`) resolves to an OBJECT on a delta chunk,
      // and that object was stringified and yielded as if it were the answer.
      // `warnOnMiss` already marks which lane we are in, and shape detection
      // below returns '' for a delta chunk it cannot read — which is what the
      // docblock's "rather than surfacing raw JSON" promises and what
      // extractFromCommonFormats does deliberately for exactly this case.
      if (warnOnMiss && answer !== undefined && answer !== null && typeof answer !== 'string') {
        return JSON.stringify(answer);
      }
      // `warnOnMiss` is off for per-line streaming: a path aimed at the whole
      // response body legitimately misses on every chunk of a JSONL stream, and
      // a warning per line would bury the log.
      if (warnOnMiss) {
        console.warn(
          `[LLMHelper] Custom Provider responsePath "${responsePath}" did not resolve against the response; `
          + `falling back to shape detection.`,
        );
      }
    }
    return this.extractFromCommonFormats(data);
  }

  /**
   * Try to extract text content from common LLM API response formats.
   * Supports: Ollama, OpenAI, Anthropic, and generic formats.
   */
  private extractFromCommonFormats(data: any): string {
    if (!data || typeof data === 'string') return data || "";

    // Ollama format: { response: "..." }
    if (typeof data.response === 'string') return data.response;

    // OpenAI format: { choices: [{ message: { content: "..." } }] }
    if (data.choices?.[0]?.message?.content) return data.choices[0].message.content;

    // OpenAI delta/streaming format: { choices: [{ delta: { content: "..." } }] }
    if (data.choices?.[0]?.delta?.content) return data.choices[0].delta.content;

    // NOTE: reasoning_content (model's thinking process) is intentionally NOT extracted
    // to avoid showing internal reasoning to users. Only final content is returned.

    // Anthropic format: { content: [{ text: "..." }] }
    if (Array.isArray(data.content) && data.content[0]?.text) return data.content[0].text;

    // Generic text field
    if (typeof data.text === 'string') return data.text;

    // Generic output field
    if (typeof data.output === 'string') return data.output;

    // Generic result field
    if (typeof data.result === 'string') return data.result;

    // For streaming responses: return empty string instead of raw JSON
    // This prevents JSON artifacts from appearing in the output
    if (data.choices?.[0]?.delta !== undefined) {
      // It's a streaming delta chunk with no extractable content
      return "";
    }

    // For streaming responses with empty choices array (e.g., final usage chunk)
    // This handles: { "choices": [], "usage": { ... } }
    if (Array.isArray(data.choices) && data.choices.length === 0) {
      return "";
    }

    // Fallback: stringify the whole response (only for non-streaming responses)
    console.warn("[LLMHelper] Could not extract text from custom provider response, returning raw JSON");
    return JSON.stringify(data);
  }

  /**
   * Map UNIVERSAL (local model) prompts to richer CUSTOM prompts.
   * Custom providers can be any cloud model, so they get detailed prompts.
   */
  private mapToCustomPrompt(prompt: string): string {
    // Map from concise UNIVERSAL to rich CUSTOM equivalents
    if (prompt === UNIVERSAL_SYSTEM_PROMPT || prompt === HARD_SYSTEM_PROMPT) return CUSTOM_SYSTEM_PROMPT;
    if (prompt === UNIVERSAL_ANSWER_PROMPT) return CUSTOM_ANSWER_PROMPT;
    if (prompt === UNIVERSAL_WHAT_TO_ANSWER_PROMPT) return CUSTOM_WHAT_TO_ANSWER_PROMPT;
    if (prompt === UNIVERSAL_RECAP_PROMPT) return CUSTOM_RECAP_PROMPT;
    if (prompt === UNIVERSAL_FOLLOWUP_PROMPT) return CUSTOM_FOLLOWUP_PROMPT;
    if (prompt === UNIVERSAL_FOLLOW_UP_QUESTIONS_PROMPT) return CUSTOM_FOLLOW_UP_QUESTIONS_PROMPT;
    if (prompt === UNIVERSAL_ASSIST_PROMPT) return CUSTOM_ASSIST_PROMPT;
    // If it's already a different override (e.g. user-supplied), pass through
    return prompt;
  }

  private async tryGenerateResponse(fullMessage: string, imagePaths?: string[], modelIdOverride?: string): Promise<string> {
    let rawResponse: string;

    if (imagePaths?.length) {
      const contents: any[] = [{ text: fullMessage }];
      for (const p of imagePaths) {
        if (fs.existsSync(p)) {
          const { mimeType, data } = await this.processImage(p);
          contents.push({
            inlineData: {
              mimeType,
              data,
            }
          });
        }
      }

      // Use current model for multimodal (allows Pro fallback)
      if (this.client) {
        rawResponse = await this.generateContent(contents, modelIdOverride);
      } else {
        throw new Error("No LLM provider configured");
      }
    } else {
      // Text-only chat
      if (this.useOllama) {
        rawResponse = await this.callOllama(fullMessage);
      } else if (this.client) {
        rawResponse = await this.generateContent([{ text: fullMessage }], modelIdOverride);
      } else {
        throw new Error("No LLM provider configured");
      }
    }

    return rawResponse || "";
  }


  /**
   * Non-streaming multimodal response from Groq (GROQ_VISION_MODEL).
   */
  private async generateWithGroqMultimodal(userMessage: string, imagePaths: string[], systemPrompt?: string): Promise<string> {
    if (!this.groqClient) throw new Error("Groq client not initialized");
    // Was MISSING entirely — the multimodal Groq path base64-encodes every
    // screenshot into `image_url` parts and shipped them under private_vision.
    this.assertOutboundScopes('groq', userMessage, imagePaths);

    await this.rateLimiters.groq.acquire();

    const messages: any[] = [];
    if (systemPrompt) {
      messages.push({ role: "system", content: systemPrompt });
    }

    const contentParts: any[] = [{ type: "text", text: userMessage }];
    for (const p of imagePaths.slice(0, GROQ_VISION_MAX_IMAGES)) {
      if (fs.existsSync(p)) {
        const { mimeType, data } = await this.processImage(p);
        contentParts.push({ type: "image_url", image_url: { url: `data:${mimeType};base64,${data}` } });
      }
    }
    messages.push({ role: "user", content: contentParts });

    const request = {
      model: GROQ_VISION_MODEL,
      messages,
      temperature: 1,
      // Groq caps qwen3.8-27b (as it did 3.6) at 16,384 completion tokens. The old 28,672 was
      // llama-4-scout's ceiling; asking for more than a model's limit is a 400,
      // not a silent clamp.
      max_completion_tokens: 16384,
      top_p: 1,
      stream: false as const,
      stop: null as string[] | null,
      // GROQ_VISION_MODEL is qwen3.8-27b — a THINKING model. Without this the
      // <think> block is returned as message.content and handed straight to the
      // caller (2026-09-03). Note this call deliberately does NOT go through
      // createGroqCompletion: that ladder falls back to a TEXT-ONLY model, which
      // is wrong for an image request. So the param is applied here instead.
      ...groqReasoningParams(GROQ_VISION_MODEL),
    };
    require('./llm/providerPayloadCapture').captureProviderPayload({
      provider: 'groq', classification: 'sdk_request_object_before_serialization', payload: request,
    });
    const response = await this.groqClient.chat.completions.create(request);

    return stripLeadingReasoningBlock(response.choices[0]?.message?.content || "");
  }

  /**
   * Universal non-streaming fallback helper for internal operations (screenshot analysis, problem extraction, etc.)
   *
   * THREE-TIER RETRY ROTATION (self-improving):
   *   Tier 1: Pinned stable models (promoted only when 2+ minor versions behind)
   *   Tier 2: Latest auto-discovered models (updated every ~14 days) — 1st retry
   *   Tier 3: Same as Tier 2 — 2nd retry (with backoff between tiers)
   *
   * Provider order per tier: OpenAI -> Gemini Flash -> Claude -> Gemini Pro -> Groq Scout
   * After all cloud tiers: Custom Provider -> cURL Provider -> Ollama
   */
  private async generateWithVisionFallback(systemPrompt: string, userPrompt: string, imagePaths: string[] = []): Promise<string> {
    type ProviderAttempt = { name: string; execute: () => Promise<string> };

    // ── Screen-understanding mode ───────────────────────────────────────────
    // This is the FOURTH image-dispatch chain, and it had none of the three
    // gates the others carry (_streamChatInner, chatWithGemini,
    // streamChatWithGemini) — so driving analyzeImageFiles() with
    // private_vision AND the `screenshots` scope denied put the pixels on the
    // wire to Gemini with both switches off.
    //
    // Its entry points (analyzeImageFiles, generateRollingScript,
    // debugSolutionWithImages, extractProblemFromImages) are currently reached
    // only from an unwired IPC and from ProcessingHelper.processScreenshots(),
    // which nothing in the main process calls — so the leak was armed behind a
    // door that is not connected. The gate lives HERE rather than at those
    // callers so it does not depend on them staying dead.
    const deniedForVision = this.getDeniedOutboundScopes(userPrompt, imagePaths);
    {
      const { decision, localAvailable } =
        await this.resolveOutboundVisionDecision(imagePaths, !deniedForVision.includes('screenshots'));
      if (decision.action === 'block') {
        console.warn(`[VisionPolicy] blocked (vision fallback): ${decision.reason}`);
        return decision.message ?? PRIVATE_VISION_NO_LOCAL_MESSAGE;
      }
      if (decision.action === 'local_only') {
        if (localAvailable) {
          console.warn(`[VisionPolicy] routing screenshot to local vision (vision fallback): ${decision.reason}`);
          return await this.callOllama(`${systemPrompt}\n\n${userPrompt}`, imagePaths, undefined);
        }
        if (decision.whenLocalUnavailable === 'block') {
          console.warn(`[VisionPolicy] blocked, no local vision (vision fallback): ${decision.reason}`);
          return decision.message ?? PRIVATE_VISION_NO_LOCAL_MESSAGE;
        }
        // drop_images: the scope forbids the cloud and there is no local model.
        // Discard the image and answer without it — the Privacy panel's
        // "Omitted" badge describes exactly this.
        console.warn(`[VisionPolicy] dropping screenshot, no local vision (vision fallback): ${decision.reason}`);
        imagePaths = [];
      }
    }

    const isMultimodal = imagePaths.length > 0;

    // Helper: build a provider attempt for a given family + model ID
    const buildProviderForFamily = (family: ModelFamily, modelId: string): ProviderAttempt | null => {
      switch (family) {
        case ModelFamily.OPENAI:
          if (!this.openaiClient) return null;
          return {
            name: `OpenAI (${modelId})`,
            execute: () => this.generateWithOpenai(userPrompt, systemPrompt, isMultimodal ? imagePaths : undefined, modelId)
          };

        case ModelFamily.GEMINI_FLASH:
          if (!this.client) return null;
          if (isMultimodal) {
            return {
              name: `Gemini Flash (${modelId})`,
              execute: async () => {
                const contents: any[] = [{ text: `${systemPrompt}\n\n${userPrompt}` }];
                for (const p of imagePaths) {
                  if (fs.existsSync(p)) {
                    const { mimeType, data } = await this.processImage(p);
                    contents.push({ inlineData: { mimeType, data } });
                  }
                }
                return await this.generateContent(contents, modelId);
              }
            };
          }
          return {
            name: `Gemini Flash (${modelId})`,
            execute: () => this.generateContent([{ text: `${systemPrompt}\n\n${userPrompt}` }], modelId)
          };

        case ModelFamily.CLAUDE:
          if (!this.claudeClient) return null;
          return {
            name: `Claude (${modelId})`,
            execute: () => this.generateWithClaude(userPrompt, systemPrompt, isMultimodal ? imagePaths : undefined, modelId)
          };

        case ModelFamily.GEMINI_PRO:
          if (!this.client) return null;
          if (isMultimodal) {
            return {
              name: `Gemini Pro (${modelId})`,
              execute: async () => {
                const contents: any[] = [{ text: `${systemPrompt}\n\n${userPrompt}` }];
                for (const p of imagePaths) {
                  if (fs.existsSync(p)) {
                    const { mimeType, data } = await this.processImage(p);
                    contents.push({ inlineData: { mimeType, data } });
                  }
                }
                return await this.generateContent(contents, modelId);
              }
            };
          }
          return {
            name: `Gemini Pro (${modelId})`,
            execute: () => this.generateContent([{ text: `${systemPrompt}\n\n${userPrompt}` }], modelId)
          };

        case ModelFamily.GROQ_LLAMA:
          if (!this.groqClient) return null;
          if (isMultimodal) {
            return {
              name: `Groq (${modelId})`,
              execute: () => this.generateWithGroqMultimodal(userPrompt, imagePaths, systemPrompt)
            };
          }
          return {
            name: `Groq (${modelId})`,
            // CACHE: pass system separately so Groq prefix-cache hits across turns.
            execute: () => this.generateWithGroq(userPrompt, modelId, systemPrompt)
          };

        default:
          return null;
      }
    };

    // ──────────────────────────────────────────────────────────────────
    // Build 3-tier retry rotation from ModelVersionManager.
    // PRIORITY ORDER: OpenAI (fastest) → Claude → Gemini Flash-Lite → Gemini
    //                 Flash → Gemini Pro → Groq Scout → remaining providers.
    // Each provider gets MAX_RETRIES_PER_PROVIDER attempts before moving on.
    // Providers are re-ordered dynamically when a provider is unavailable.
    // NOTE: ModelVersionManager folds flash-lite into the GEMINI_FLASH family
    // (its baseline is 3.7-flash), so flash-lite never surfaces via tiers. We
    // inject it explicitly ahead of the flash tier attempt below so the Gemini
    // cascade leads with the cheapest model.
    // ──────────────────────────────────────────────────────────────────
    const MAX_RETRIES_PER_PROVIDER = 3;

    const allTiers = this.modelVersionManager.getAllVisionTiers();

    // Sort tiers to enforce priority: OpenAI → Claude → Gemini Flash → Gemini Pro → Groq → others
    const VISION_PRIORITY: ModelFamily[] = [
      ModelFamily.OPENAI,
      ModelFamily.CLAUDE,
      ModelFamily.GEMINI_FLASH,
      ModelFamily.GEMINI_PRO,
      ModelFamily.GROQ_LLAMA,
    ];

    const sortedAllTiers = [...allTiers].sort((a, b) => {
      const aIdx = VISION_PRIORITY.indexOf(a.family);
      const bIdx = VISION_PRIORITY.indexOf(b.family);
      if (aIdx === -1 && bIdx === -1) return 0;
      if (aIdx === -1) return 1;
      if (bIdx === -1) return -1;
      return aIdx - bIdx;
    });

    const buildTierProviders = (tierKey: 'tier1' | 'tier2' | 'tier3'): ProviderAttempt[] => {
      const result: ProviderAttempt[] = [];
      for (const entry of sortedAllTiers) {
        // Lead the Gemini Flash family with flash-lite (cheapest/fastest) so the
        // per-tier Gemini order is flash-lite → flash → pro. tier2/tier3 are pure
        // retries of tier1, so only inject on tier1 to avoid redundant attempts.
        if (entry.family === ModelFamily.GEMINI_FLASH && tierKey === 'tier1') {
          const liteAttempt = buildProviderForFamily(ModelFamily.GEMINI_FLASH, GEMINI_FLASH_LITE_MODEL);
          if (liteAttempt) result.push(liteAttempt);
        }
        const modelId = entry[tierKey];
        const attempt = buildProviderForFamily(entry.family, modelId);
        if (attempt) result.push(attempt);
      }
      return result;
    };

    const tier1Providers = buildTierProviders('tier1');
    const tier2Providers = buildTierProviders('tier2');
    const tier3Providers = buildTierProviders('tier3'); // Same as tier2 — pure retry


    // ──────────────────────────────────────────────────────────────────
    // Local fallback providers (appended after all cloud tiers)
    // ──────────────────────────────────────────────────────────────────
    const localProviders: ProviderAttempt[] = [];

    // See PROVIDER_LABEL_FAMILY: `custom` is the family id the Providers panel
    // writes for "Disable custom providers (keeps them saved)".
    const customProvidersOff = this.isProviderDisabled('custom');

    if (this.customProvider && !customProvidersOff) {
      if (isMultimodal) {
        localProviders.push({
          name: `Custom Provider (${this.customProvider.name})`,
          execute: () => this.executeCustomProvider(
            this.customProvider!.curlCommand,
            `${systemPrompt}\n\n${userPrompt}`,
            systemPrompt,
            userPrompt,
            "",
            imagePaths[0],
            this.customProvider!.responsePath
          )
        });
      } else {
        localProviders.push({
          name: `Custom Provider (${this.customProvider.name})`,
          execute: () => this.executeCustomProvider(
            this.customProvider!.curlCommand,
            `${systemPrompt}\n\n${userPrompt}`,
            systemPrompt,
            userPrompt,
            "",
            undefined,
            this.customProvider!.responsePath
          )
        });
      }
    }

    if (this.activeCurlProvider && !this.customProvider && !customProvidersOff) {
      localProviders.push({
        name: `cURL Provider (${this.activeCurlProvider.name})`,
        execute: () => this.chatWithCurl(userPrompt, systemPrompt, isMultimodal ? imagePaths[0] : undefined)
      });
    }

    if (this.useOllama) {
      localProviders.push({
        name: `Ollama (${this.ollamaModel})`,
        execute: () => this.callOllama(`${systemPrompt}\n\n${userPrompt}`, isMultimodal ? imagePaths[0] : undefined)
      });
    }

    // ──────────────────────────────────────────────────────────────────
    // Codex CLI runs FIRST when available — same priority as in chat() so
    // every AI feature that flows through generateWithVisionFallback
    // (analyzeImageFiles, generateRollingScript, debugSolutionWithImages,
    // extractProblemFromImages, generateSolution) honors the user's pick.
    // On failure we fall back to the cloud tier rotation below.
    // ──────────────────────────────────────────────────────────────────
    if (this.isCodexAvailable()) {
      try {
        console.log(`[LLMHelper] 🚀 [Codex CLI] Attempting (${this.codexCliConfig.model}, ${isMultimodal ? imagePaths.length + ' image(s)' : 'text-only'})...`);
        const text = await this.generateWithCodexCli(userPrompt, systemPrompt, false, isMultimodal ? imagePaths : undefined);
        if (text && text.trim().length > 0) {
          console.log(`[LLMHelper] ✅ [Codex CLI] succeeded.`);
          return text;
        }
        console.warn(`[LLMHelper] ⚠️ [Codex CLI] returned empty response, falling back to cloud tiers.`);
      } catch (e: any) {
        // Same rule as the cascade below: a policy refusal must surface, not be
        // downgraded into "try the next cloud provider" — which for a
        // VisionPolicyError would mean trying to send the very image the policy
        // just refused.
        if (e?.name === 'VisionPolicyError') return e.userMessage ?? PRIVATE_VISION_NO_LOCAL_MESSAGE;
        console.warn(`[LLMHelper] ⚠️ [Codex CLI] failed: ${e.message}. Falling back to cloud tiers.`);
      }
    }

    // ──────────────────────────────────────────────────────────────────
    // Execute with per-provider retry logic and dynamic reordering.
    // Priority order: OpenAI → Claude → Gemini Flash → Gemini Pro → Groq.
    // Each provider gets MAX_RETRIES_PER_PROVIDER attempts before moving on.
    // If a provider fails (network/rate-limit/auth), dynamically bump next
    // provider to front of remaining queue (speed-based reordering).
    // ──────────────────────────────────────────────────────────────────
    const allProviders: ProviderAttempt[] = [
      ...tier1Providers,
      ...tier2Providers,
      ...tier3Providers, // Same as tier2 — pure retry
    ];

    if (allProviders.length === 0 && localProviders.length === 0) {
      throw new Error("All AI providers failed: no vision-capable providers configured.");
    }

    // Filtered view of remaining providers (mutated as we cycle)
    let remaining = [...allProviders];

    // Track which providers we've exhausted (per rotation)
    const exhausted = new Set<string>();
    let rotation = 0;
    const MAX_ROTATIONS = 3;

    while (remaining.length > 0 && rotation < MAX_ROTATIONS) {
      const provider = remaining[0];
      const providerName = provider.name;

      for (let attempt = 1; attempt <= MAX_RETRIES_PER_PROVIDER; attempt++) {
        try {
          console.log(`[LLMHelper] ${attempt === 1 ? '🚀' : attempt === 2 ? '🔁' : '🆘'} [${providerName}] attempt ${attempt}/${MAX_RETRIES_PER_PROVIDER}...`);
          const result = await provider.execute();
          if (result && result.trim().length > 0) {
            console.log(`[LLMHelper] ✅ [${providerName}] succeeded on attempt ${attempt}.`);
            return result;
          }
          console.warn(`[LLMHelper] ⚠️ [${providerName}] returned empty response (attempt ${attempt})`);
        } catch (err: any) {
          // A POLICY REFUSAL IS NOT A PROVIDER FAILURE.
          //
          // VisionPolicyError and ProviderDisabledError carry text written for
          // the user and were, until now, caught by name NOWHERE — so they were
          // swallowed here as "attempt failed", retried twice more, and the
          // cascade ended in "All AI providers failed", which tells the user
          // nothing about the setting that actually stopped the turn.
          //
          // Matched on `.name`, deliberately NOT `instanceof`: esbuild inlines
          // these modules into every entry bundle, so the class identity
          // differs across bundles and `instanceof` silently returns false.
          if (err?.name === 'VisionPolicyError') {
            console.warn(`[VisionPolicy] refusing rather than cascading: ${err.message}`);
            return err.userMessage ?? PRIVATE_VISION_NO_LOCAL_MESSAGE;
          }
          if (err?.name === 'ProviderDisabledError' || err?.name === 'ProviderScopeError') {
            // Retrying cannot help: the policy will not change mid-cascade.
            // Drop this provider and let a permitted one answer.
            console.warn(`[LLMHelper] ${providerName} refused by policy (${err.name}) — removing from chain`);
            exhausted.add(providerName);
            break;
          }
          console.warn(`[LLMHelper] ⚠️ [${providerName}] attempt ${attempt} failed: ${err.message}`);

          // Event-driven discovery: trigger on 404 / model-not-found errors
          const errMsg = (err.message || '').toLowerCase();
          if (errMsg.includes('404') || errMsg.includes('not found') || errMsg.includes('deprecated')) {
            this.modelVersionManager.onModelError(providerName).catch(() => { });
          }

          // Classify error — auth errors should not retry the same provider
          if (errMsg.includes('401') || errMsg.includes('403') || errMsg.includes('unauthorized') ||
              errMsg.includes('api key') || errMsg.includes('invalid_api') || errMsg.includes('quota')) {
            console.warn(`[LLMHelper] Non-retryable error for ${providerName} — removing from chain`);
            exhausted.add(providerName);
            break; // stop retrying this provider
          }
        }

        // Brief pause between retries for the same provider
        if (attempt < MAX_RETRIES_PER_PROVIDER) {
          const backoffMs = 500 * attempt;
          await new Promise(resolve => setTimeout(resolve, backoffMs));
        }
      }

      // Provider exhausted all retries (or was skipped) — remove and try next
      remaining.shift();

      // Dynamic reordering: if this provider failed due to availability (not empty output),
      // boost the NEXT faster provider in the priority list to front
      if (exhausted.has(providerName) && remaining.length > 1) {
        const nextIdx = remaining.findIndex(p => !exhausted.has(p.name));
        if (nextIdx > 0) {
          const [bumped] = remaining.splice(nextIdx, 1);
          remaining.unshift(bumped);
          console.log(`[LLMHelper] 🔀 Dynamic reorder: moved "${bumped.name}" to front of queue`);
        }
      }

      // When all cloud providers exhausted in this rotation, reset and try again
      if (remaining.length === 0 && rotation < MAX_ROTATIONS - 1) {
        rotation++;
        remaining = [...allProviders].filter(p => !exhausted.has(p.name));
        if (remaining.length > 0) {
          const backoffMs = 1000 * Math.pow(2, rotation);
          console.log(`[LLMHelper] 🔄 Rotation ${rotation + 1}/${MAX_ROTATIONS} — retrying remaining after ${backoffMs}ms...`);
          await new Promise(resolve => setTimeout(resolve, backoffMs));
        }
      }
    }

    // ──────────────────────────────────────────────────────────────────
    // Local fallback — absolute last resort after all cloud tiers exhausted
    // ──────────────────────────────────────────────────────────────────
    for (const provider of localProviders) {
      try {
        console.log(`[LLMHelper] 🏠 [Local Fallback] Attempting ${provider.name}...`);
        const result = await provider.execute();
        if (result && result.trim().length > 0) {
          console.log(`[LLMHelper] ✅ [Local Fallback] ${provider.name} succeeded.`);
          return result;
        }
      } catch (err: any) {
        console.warn(`[LLMHelper] ⚠️ [Local Fallback] ${provider.name} failed: ${err.message}`);
      }
    }

    throw new Error("All AI providers failed across all 3 tiers and local fallbacks.");
  }



  /**
   * Stream chat response with Groq-first fallback chain for text-only,
   * and Gemini-only for multimodal (images)
   *
   * TEXT-ONLY FALLBACK CHAIN:
   * 1. Groq (qwen/qwen3.8-27b) - Primary
   * 2. Gemini Flash - 1st fallback
   * 3. Gemini Flash + Pro parallel - 2nd fallback
   * 4. Gemini Flash retries (max 3) - Last resort
   *
   * MULTIMODAL: Gemini-only (existing logic)
   */
  // F7 (code-review 2026-08-14): `outcome` is the RAG path's equivalent of
  // streamChatWithOutcome. This generator is consumed DIRECTLY by RAGManager
  // (not via streamChat), so the truncation sentinel cannot be used here — it
  // would leak into the rendered answer. Callers that persist or finalize the
  // buffered result must pass an object and read `outcome.incomplete` after
  // the stream ends; the cap and post-commit-failure branches below set it.
  public async * streamChatWithGemini(message: string, imagePaths?: string[], context?: string, skipSystemPrompt: boolean = false, abortSignal?: AbortSignal, outcome?: { incomplete?: boolean; reason?: 'output_cap' | 'provider_died_post_commit' }): AsyncGenerator<string, void, unknown> {
    console.log(`[LLMHelper] streamChatWithGemini called`, { messageLength: message.length, imageCount: imagePaths?.length ?? 0, hasContext: Boolean(context) });

    let isMultimodal = !!(imagePaths?.length);
    const contextScopes = context ? ['transcript' as ProviderDataScope, ...this.inferContextScopes(context)] : [];
    const deniedOutboundScopes = this.getDeniedOutboundScopes(message, imagePaths, contextScopes);
    if (deniedOutboundScopes.length > 0) {
      const ollamaAvailable = this.useOllama && await this.ensureOllamaModelSelected(deniedOutboundScopes.includes('screenshots') || Boolean(imagePaths?.length));
      for (const scope of deniedOutboundScopes) {
        this.logScopeFallback(scope, ollamaAvailable ? 'routing' : 'omitting');
      }
      if (ollamaAvailable) {
        const localCombined = context ? `CONTEXT:\n${context}\n\nUSER QUESTION:\n${message}` : message;
        const ollamaScopePrompt = skipSystemPrompt ? undefined : this.resolveLocalSystemPrompt(this.injectLanguageInstruction(HARD_SYSTEM_PROMPT));
        yield await this.callOllama(localCombined, imagePaths, ollamaScopePrompt);
        return;
      }
      const shouldOmitContext = deniedOutboundScopes.some(scope => scope === 'transcript' || scope === 'reference_files' || scope === 'profile_history' || scope === 'post_call_summary');
      if (shouldOmitContext) context = undefined;
      // Same defect as _streamChatInner: clearing `context` does nothing when
      // the scoped material is embedded in the MESSAGE (every composed prompt).
      message = this.stripDeniedScopedBlocksFromMessage(message, deniedOutboundScopes);
      if (deniedOutboundScopes.includes('screenshots')) imagePaths = undefined;
      isMultimodal = !!(imagePaths?.length);
    }

    // Screen-understanding mode — streaming twin of the _streamChatInner gate.
    {
      const { decision: vd, localAvailable } =
        await this.resolveOutboundVisionDecision(imagePaths, !deniedOutboundScopes.includes('screenshots'));
      if (vd.action === 'block') { yield vd.message ?? PRIVATE_VISION_NO_LOCAL_MESSAGE; return; }
      if (vd.action === 'local_only') {
        if (localAvailable) {
          const localCombined = context ? `CONTEXT:\n${context}\n\nUSER QUESTION:\n${message}` : message;
          const localPrompt = skipSystemPrompt ? undefined : this.resolveLocalSystemPrompt(this.injectLanguageInstruction(HARD_SYSTEM_PROMPT));
          yield await this.callOllama(localCombined, imagePaths, localPrompt);
          return;
        }
        if (vd.whenLocalUnavailable === 'block') { yield vd.message ?? PRIVATE_VISION_NO_LOCAL_MESSAGE; return; }
        imagePaths = undefined;
        isMultimodal = false;
      }
    }

    // Build single-string messages for Groq/Gemini (which use combined prompts)
    const buildCombinedMessage = (systemPrompt: string) => {
      const finalPrompt = skipSystemPrompt ? systemPrompt : this.injectLanguageInstruction(systemPrompt);
      if (skipSystemPrompt) {
        return context
          ? `CONTEXT:\n${context}\n\nUSER QUESTION:\n${message}`
          : message;
      }
      return context
        ? `${finalPrompt}\n\nCONTEXT:\n${context}\n\nUSER QUESTION:\n${message}`
        : `${finalPrompt}\n\n${message}`;
    };

    // For OpenAI/Claude: separate system prompt + user message (proper API pattern)
    const userContent = context
      ? `CONTEXT:\n${context}\n\nUSER QUESTION:\n${message}`
      : message;

    // Prompt System v2 (flag promptSystemV2): one provider-neutral base prompt
    // replaces the four drifted per-provider personalities on this legacy
    // entry point. Flag off → null, and every provider keeps its constant.
    const v2StreamBase: string | null = (() => {
      try {
        const { resolveV2SystemPrompt, v2TierForPromptTier } = require('./llm/promptSystemV2');
        return resolveV2SystemPrompt({ action: 'answer', tier: v2TierForPromptTier(this.getPromptTier()) });
      } catch { return null; }
    })();

    const combinedMessages = {
      gemini: buildCombinedMessage(v2StreamBase ?? HARD_SYSTEM_PROMPT),
      groq: buildCombinedMessage(v2StreamBase ?? GROQ_SYSTEM_PROMPT),
    };

    // CACHE: separate system for Groq's prefix cache (used by streamWithGroq below).
    const groqSystemForCache = skipSystemPrompt ? undefined : this.injectLanguageInstruction(v2StreamBase ?? GROQ_SYSTEM_PROMPT);
    // CACHE: separate system for Gemini's systemInstruction channel.
    const geminiSystemForCache = skipSystemPrompt ? undefined : this.injectLanguageInstruction(v2StreamBase ?? HARD_SYSTEM_PROMPT);

    if (this.useOllama) {
      const response = await this.callOllama(combinedMessages.gemini, imagePaths?.[0]);
      yield response;
      return;
    }

    // ============================================================
    // SMART DYNAMIC FALLBACK: Build provider list using auto-discovered
    // text models from ModelVersionManager.
    // Multimodal requests EXCLUDE Groq (no vision support)
    // Text-only requests can use ALL providers
    // OpenAI/Claude use proper system+user message separation for quality
    // ============================================================
    type ProviderAttempt = { name: string; execute: () => AsyncGenerator<string, void, unknown> };
    const providers: ProviderAttempt[] = [];

    // System prompts for OpenAI/Claude (skipped if skipSystemPrompt)
    const openaiSystemPrompt = skipSystemPrompt ? undefined : this.injectLanguageInstruction(v2StreamBase ?? OPENAI_SYSTEM_PROMPT);
    const claudeSystemPrompt = skipSystemPrompt ? undefined : this.injectLanguageInstruction(v2StreamBase ?? CLAUDE_SYSTEM_PROMPT);

    // Get auto-discovered text model IDs from ModelVersionManager
    const textOpenAI = this.modelVersionManager.getTextTieredModels(TextModelFamily.OPENAI).tier1;
    const textGeminiFlash = this.modelVersionManager.getTextTieredModels(TextModelFamily.GEMINI_FLASH).tier1;
    const textGeminiPro = this.modelVersionManager.getTextTieredModels(TextModelFamily.GEMINI_PRO).tier1;
    const textClaude = this.modelVersionManager.getTextTieredModels(TextModelFamily.CLAUDE).tier1;
    const textGroq = this.modelVersionManager.getTextTieredModels(TextModelFamily.GROQ).tier1;

    if (isMultimodal) {
      // MULTIMODAL PROVIDER ORDER: [Natively] -> Codex CLI -> OpenAI -> Gemini Flash-Lite -> Gemini Flash -> Claude -> Gemini Pro -> Groq Scout 4
      if (this.hasNatively()) {
        providers.push({ name: 'Natively API', execute: () => this.streamWithNatively(userContent, openaiSystemPrompt, imagePaths, abortSignal) });
      }
      if (this.isCodexAvailable()) {
        providers.push({ name: `Codex CLI (${this.codexCliConfig.model})`, execute: () => this.streamWithCodexCli(userContent, openaiSystemPrompt, false, imagePaths, abortSignal) });
      }
      if (this.openaiClient) {
        providers.push({ name: `OpenAI (${textOpenAI})`, execute: () => this.streamWithOpenaiMultimodal(userContent, imagePaths!, openaiSystemPrompt, textOpenAI, abortSignal) });
      }
      if (this.client) {
        // Gemini cascade leads with flash-lite (cheapest/fastest), then flash.
        // CACHE: pass system via systemInstruction so it is separated from per-request contents.
        providers.push({ name: `Gemini Flash-Lite (${GEMINI_FLASH_LITE_MODEL})`, execute: () => this.streamWithGeminiModel(userContent, GEMINI_FLASH_LITE_MODEL, imagePaths, geminiSystemForCache, abortSignal) });
        providers.push({ name: `Gemini Flash (${textGeminiFlash})`, execute: () => this.streamWithGeminiModel(userContent, textGeminiFlash, imagePaths, geminiSystemForCache, abortSignal) });
      }
      if (this.claudeClient) {
        providers.push({ name: `Claude (${textClaude})`, execute: () => this.streamWithClaudeMultimodal(userContent, imagePaths!, claudeSystemPrompt, textClaude, abortSignal) });
      }
      if (this.client) {
        // CACHE: pass system via systemInstruction so it is separated from per-request contents.
        providers.push({ name: `Gemini Pro (${textGeminiPro})`, execute: () => this.streamWithGeminiModel(userContent, textGeminiPro, imagePaths, geminiSystemForCache, abortSignal) });
      }
      if (this.groqClient) {
        providers.push({ name: `Groq (${GROQ_VISION_MODEL})`, execute: () => this.streamWithGroqMultimodal(userContent, imagePaths!, openaiSystemPrompt, abortSignal) });
      }
    } else {
      // TEXT-ONLY PROVIDER ORDER: [Natively] -> Codex CLI -> OpenAI -> Claude -> Gemini Flash-Lite -> Gemini Flash -> Gemini Pro -> Groq
      // Groq is demoted to LAST because the free Groq tier has a low TPM
      // rate-limit that 413s on context-heavy prompts (e.g. a full meeting
      // summary + transcript shovelled into the fallback Gemini call).
      // Gemini cascade handles the same prompts at much higher quotas.
      if (this.hasNatively()) {
        providers.push({ name: 'Natively API', execute: () => this.streamWithNatively(userContent, openaiSystemPrompt, undefined, abortSignal) });
      }
      if (this.isCodexAvailable()) {
        providers.push({ name: `Codex CLI (${this.codexCliConfig.model})`, execute: () => this.streamWithCodexCli(userContent, openaiSystemPrompt, false, undefined, abortSignal) });
      }
      if (this.openaiClient) {
        providers.push({ name: `OpenAI (${textOpenAI})`, execute: () => this.streamWithOpenai(userContent, openaiSystemPrompt, textOpenAI, abortSignal) });
      }
      if (this.claudeClient) {
        providers.push({ name: `Claude (${textClaude})`, execute: () => this.streamWithClaude(userContent, claudeSystemPrompt, textClaude, abortSignal) });
      }
      // DeepSeek text-only fallback — mirrors the router order in routeLLMProviders.
      // Skip silently after a permanent key/billing failure (402) so the chain stops
      // re-attempting the dead endpoint every rotation (would otherwise waste a few
      // seconds × N rotations before yielding the "All AI services are currently
      // unavailable" toast). The flag is set by streamWithDeepseek when isPermanentKeyError
      // returns true (402 / billing / insufficient_credit / 401/403) and is cleared
      // when the user re-saves a DeepSeek key or wipes the field.
      if (this.deepseekClient && !this.deepseekPermanentlyDead) {
        const dsModel = this.isDeepseekModel(this.cloudSelectionId()) ? this.cloudSelectionId() : DEEPSEEK_MODEL;
        providers.push({ name: `DeepSeek (${dsModel})`, execute: () => this.streamWithDeepseek(userContent, openaiSystemPrompt, dsModel, abortSignal) });
      } else if (this.deepseekClient && this.deepseekPermanentlyDead) {
        // Once-per-session: only warn the first time the breaker skips DeepSeek so
        // the log isn't spammed on every chat after the trip. Reset on app restart
        // (in-memory only) or when the user re-saves / wipes the DeepSeek key.
        if (!this.deepseekSkipWarned) {
          this.deepseekSkipWarned = true;
          console.warn('[LLMHelper] DeepSeek permanently disabled for this session after a 402/billing failure. Restart the app or update the key to re-enable.');
        }
      }
      if (this.client) {
        // Gemini cascade leads with flash-lite (cheapest/fastest), then flash, then pro.
        // CACHE: pass system via systemInstruction so it is separated from per-request contents.
        providers.push({ name: `Gemini Flash-Lite (${GEMINI_FLASH_LITE_MODEL})`, execute: () => this.streamWithGeminiModel(userContent, GEMINI_FLASH_LITE_MODEL, undefined, geminiSystemForCache, abortSignal) });
        providers.push({ name: `Gemini Flash (${textGeminiFlash})`, execute: () => this.streamWithGeminiModel(userContent, textGeminiFlash, undefined, geminiSystemForCache, abortSignal) });
        providers.push({ name: `Gemini Pro (${textGeminiPro})`, execute: () => this.streamWithGeminiModel(userContent, textGeminiPro, undefined, geminiSystemForCache, abortSignal) });
      }
      // Groq moved to the END of the chain so it only fires when no other
      // configured provider handles the request. See comment above.
      if (this.groqClient) {
        // CACHE: pass system separately so Groq prefix-cache hits across turns.
        providers.push({ name: `Groq (${textGroq})`, execute: () => this.streamWithGroq(userContent, textGroq, groqSystemForCache, abortSignal) });
      }
    }

    if (providers.length === 0) {
      if (isMultimodal && imagePaths && this.deepseekClient) {
        yield "DeepSeek is configured for text-only requests. Add a vision-capable provider like Gemini, OpenAI, Claude, Groq, or Natively to analyze images.";
        return;
      }
      yield this.noProviderAvailableMessage();
      return;
    }

    // ============================================================
    // PRIORITIZE USER'S SELECTED PROVIDER
    // Ensure the model the user selected handles the request first
    // before falling back to others.
    // ============================================================
    const currentFamilyLabel = this.currentModelId === 'natively' ? 'Natively'
      : this.isClaudeModel(this.currentModelId) ? 'Claude'
        : this.isOpenAiModel(this.currentModelId) ? 'OpenAI'
          : this.isGroqModel(this.currentModelId) ? 'Groq'
            : this.isDeepseekModel(this.currentModelId) ? 'DeepSeek'
              : this.isGeminiModel(this.currentModelId) ? 'Gemini'
                : '';

    if (currentFamilyLabel) {
      providers.sort((a, b) => {
        if (a.name.startsWith(currentFamilyLabel) && !b.name.startsWith(currentFamilyLabel)) return -1;
        if (!a.name.startsWith(currentFamilyLabel) && b.name.startsWith(currentFamilyLabel)) return 1;
        return 0;
      });
    }

    // Natively is always first when configured, regardless of which model is selected.
    // The sort above may have displaced it — restore it to position 0.
    if (this.hasNatively() && providers[0]?.name !== 'Natively API') {
      const idx = providers.findIndex(p => p.name === 'Natively API');
      if (idx > 0) {
        const [entry] = providers.splice(idx, 1);
        providers.unshift(entry);
      }
    }

    // ============================================================
    // RELENTLESS RETRY: Try all providers, then retry entire chain
    // with exponential backoff. Max 2 full rotations.
    // ============================================================
    const MAX_FULL_ROTATIONS = 3;
    const delayWithAbort = (ms: number): Promise<void> => new Promise<void>((resolve, reject) => {
      if (abortSignal?.aborted) { reject(abortSignal.reason ?? new Error('stream aborted')); return; }
      const timer = setTimeout(() => {
        if (abortSignal) abortSignal.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      const onAbort = () => {
        clearTimeout(timer);
        reject(abortSignal?.reason ?? new Error('stream aborted'));
      };
      timer.unref?.();
      abortSignal?.addEventListener('abort', onAbort, { once: true });
    });

    // Commit tracking: identical rule to _streamChatInner and the vision path.
    // The rotation loop below retries the WHOLE provider list up to 3 times, so
    // without this an error after the first token could append as many as
    // 3 x providers.length complete answers to the partial the user already saw.
    const commit = { emitted: false };
    // Total-output budget, shared across every rotation so a looping provider
    // cannot get a fresh 16k on each retry. See capOutput.
    const outputBudget: { chars: number; truncated?: boolean } = { chars: 0 };

    for (let rotation = 0; rotation < MAX_FULL_ROTATIONS; rotation++) {
      if (abortSignal?.aborted) return;
      if (rotation > 0) {
        const backoffMs = 1000 * rotation;
        console.log(`[LLMHelper] 🔄 Starting rotation ${rotation + 1}/${MAX_FULL_ROTATIONS} after ${backoffMs}ms backoff...`);
        await delayWithAbort(backoffMs).catch((): void => {});
        if (abortSignal?.aborted) return;
      }

      for (let i = 0; i < providers.length; i++) {
        if (abortSignal?.aborted) return;
        const provider = providers[i];
        try {
          console.log(`[LLMHelper] ${rotation === 0 ? '🚀' : '🔁'} Attempting ${provider.name}...`);
          yield* this.capOutput(this.trackCommit(provider.execute() as any, commit), outputBudget, provider.name);
          if (outputBudget.truncated) {
            // A capped stream is NOT a success. Logging it as one is how a
            // mid-sentence RAG/doc-grounded answer reached the operator log,
            // and the caller, looking exactly like a finished one.
            console.warn(`[LLMHelper] ⚠️ ${provider.name} stream ended INCOMPLETE (output cap reached)`);
            if (outcome) { outcome.incomplete = true; outcome.reason = 'output_cap'; }
          } else {
            console.log(`[LLMHelper] ✅ ${provider.name} stream completed successfully`);
          }
          return; // exit immediately — the turn is over either way
        } catch (err: any) {
          if (commit.emitted) {
            console.warn(`[LLMHelper] ⚠️ ${provider.name} failed AFTER first token — ending stream rather than appending a second answer: ${err.message}`);
            // NOTE: no truncation sentinel here. This generator is consumed directly by
            // RAGManager (not via streamChat), so a sentinel would leak into its output.
            // Truncation signalling for this path is the `outcome` out-param (F7).
            if (outcome) { outcome.incomplete = true; outcome.reason = 'provider_died_post_commit'; }
            return;
          }
          console.warn(`[LLMHelper] ⚠️ ${provider.name} failed: ${err.message}`);
          // Continue to next provider
        }
      }
    }

    // Truly exhausted after all rotations
    console.error(`[LLMHelper] ❌ All providers exhausted after ${MAX_FULL_ROTATIONS} rotations`);
    yield "All AI services are currently unavailable. Please check your API keys and try again.";
  }

  // ════════════════════════════════════════════════════════════════════════
  // UNIFIED STREAMING VISION FALLBACK
  // ════════════════════════════════════════════════════════════════════════
  //
  // The single multimodal (screenshot + text) entry point for streaming. Every
  // image-bearing streamChat request routes here so we get ONE robust, telemetry-
  // rich fallback chain instead of the old ad-hoc per-model routing that died
  // when the selected model (e.g. `natively`) timed out and only Gemini remained.
  //
  // Design — the "commit point" / first-token-buffering pattern used by LiteLLM,
  // OpenRouter, and the Vercel AI SDK for streaming fallback:
  //   1. Open a provider's stream but DO NOT forward any chunk yet.
  //   2. Race the first token against a time-to-first-token (TTFT) timeout.
  //      • If the provider errors / times out BEFORE chunk #1 → the caller has
  //        seen nothing, so we silently abort and try the next provider/attempt.
  //   3. On the first real content chunk we COMMIT: flush it and stream the rest
  //      straight through. A failure AFTER commit cannot switch providers (that
  //      would duplicate output) — we end the stream gracefully.
  //
  // Priority order (user-specified): OpenAI → Claude → Gemini Flash → Gemini Pro
  //   → Groq Scout → Natively → (local) Custom → Ollama. Healthy providers are
  //   then re-ordered fastest-first by measured TTFT EWMA ("rearrange the queue
  //   in the speed"). Explicitly-selected local providers (Ollama / Custom) are
  //   honored first; local-only mode uses local providers exclusively.
  //
  // Per provider: up to VISION_MAX_ATTEMPTS attempts (model tier1→tier2→tier3 on
  //   cloud families, so a deprecated/404 model self-heals). Exponential backoff
  //   with full jitter between retries. Auth/quota → open the breaker long; the
  //   provider is skipped for the rest of the cooldown window.
  //
  // Config sourced from production gateways (LiteLLM reliability docs, Opossum,
  // OpenRouter latency guide, Vercel AI SDK settings). The orchestration state
  // machine lives in ./llm/visionStreamFallback so it can be unit-tested with
  // deterministic fake providers; this method only builds the concrete chain.
  private async *streamVisionWithFallback(
    req: { userContent: string; message: string; context?: string; imagePaths: string[]; systemPrompt: string },
    abortSignal?: AbortSignal,
  ): AsyncGenerator<string, void, unknown> {
    const ordered = await this.buildVisionChain(req);

    // Delegate the first-token-commit + retry + circuit-breaker state machine.
    // Hedging is on, but only the Natively rung sets hedgeWith (its parallel
    // retry, see NATIVELY_VISION_HEDGE_MS); the Gemini cascade stays strict
    // serial (flash-lite → flash → pro) and nothing else is raced. The delay
    // floor is 4s; the engine's TTFT average (×0.6) can push it to 6s at most.
    yield* runStreamingVisionFallback(
      ordered,
      {
        ...DEFAULT_VISION_FALLBACK_CONFIG,
        hedgeEnabled: true,
        hedgeDelayDefaultMs: NATIVELY_VISION_HEDGE_MS,
        hedgeDelayMinMs: NATIVELY_VISION_HEDGE_MS,
        hedgeDelayMaxMs: Math.max(NATIVELY_VISION_HEDGE_MS, DEFAULT_VISION_FALLBACK_CONFIG.hedgeDelayMaxMs),
      },
      this.visionHealth,
      {
        log: (m) => console.log(m),
        warn: (m) => console.warn(m),
        // Mirrors the non-streaming vision path's 404 handling (see the
        // onModelError call in generateWithVisionFallback). Without this the
        // LIVE vision path — the one users actually hit — could never tell the
        // version manager its pinned model had been retired, so a decommissioned
        // id stayed pinned indefinitely (Groq llama-4-scout, 2026-08-12).
        onModelGone: (_id, name) => {
          this.modelVersionManager.onModelError(name).catch(() => { });
        },
        // A real screenshot refused as image-unsupported contradicts whatever
        // said this model reads images: test it again now (2026-10-01).
        onNoVision: (id) => {
          const selected = (() => { try { return this.getDirectAssistSelection().provider; } catch { return null; } })();
          // `<provider>_selected` is the rung that ran the selected model itself.
          if (id === selected || id === `${selected}_selected`) this.maybeProbeSelectedVision({ force: true });
        },
      },
      abortSignal,
    );
  }

  /**
   * The rungs for one screenshot turn, in the order they will be tried
   * (2026-10-01: split out of streamVisionWithFallback so the order can be
   * recorded and compared; phase 5a changes who leads). Throws the "No
   * vision-capable provider configured…" errors when nothing can read it.
   */
  private async buildVisionChain(
    req: { userContent: string; message: string; context?: string; imagePaths: string[]; systemPrompt: string },
    /** True on the one rebuild after a passed on-the-spot test: never test twice. */
    retested = false,
  ): Promise<VisionStreamProvider[]> {
    const { userContent, message, context, imagePaths, systemPrompt } = req;

    // ── Resolve per-family model tiers (tier1→tier2→tier3 across attempts) ──
    // Still unknown (a test that hit a transient failure)? Try again in the
    // background; a no-op when the answer is known or the retry is backing off.
    this.maybeProbeSelectedVision();
    const tiers = this.modelVersionManager.getAllVisionTiers();
    const tierModel = (family: ModelFamily, attempt: number): string | undefined => {
      const entry = tiers.find(t => t.family === family);
      if (!entry) return undefined;
      return attempt <= 1 ? entry.tier1 : attempt === 2 ? entry.tier2 : entry.tier3;
    };

    // ── Per-provider TTFT budgets (vision is slower than text) ──────────────
    // Screenshot analysis (esp. multiple screenshots) needs a longer first-token
    // budget than text — the old 8s default aborted healthy-but-slow vision
    // responses. Base 20s for flash/flash-lite/other; 30s for the heavier Pro.
    // Each extra screenshot beyond the first adds 5s (multimodal prefill scales
    // with image count), capped so a runaway request still fails over.
    const imgCount = Math.max(1, imagePaths?.length ?? 1);
    const imageBumpMs = Math.min((imgCount - 1) * 5_000, 20_000);
    const FLASH_TTFT_MS = Math.min(20_000 + imageBumpMs, 40_000);
    const PRO_TTFT_MS = Math.min(30_000 + imageBumpMs, 50_000);

    // ── Build the candidate provider list ──────────────────────────────────
    const cloud: VisionStreamProvider[] = [];
    const localOnly = this.isLocalOnlyMode;
    let prio = 0;
    // Direct DeepSeek (2026-10-01): is it the model the user selected, and does
    // the resolver say that model reads images? The name list for Flash
    // (measured), or a passed one-time test. Never on unknown: deepseek-v4-pro
    // answers HTTP 200 without seeing the image, so an unverified DeepSeek
    // model would be a blind answer.
    const deepseekSelected = !this.useOllama && !this.customProvider && !this.activeCurlProvider && this.isDeepseekModel(this.currentModelId);
    const deepseekReads = deepseekSelected && readsImages(this.visionVerdict({ provider: 'deepseek', model: this.currentModelId }), false);
    // The user's own DIRECT model (2026-10-01): it reads its own screenshot when
    // the resolver says it reads images — the name list, provider data or a
    // passed one-time test. Unknown and "no" get no rung of their own: the
    // vendor's fixed vision model below answers, so nothing is sent blind.
    // Custom, cURL and Ollama selections win in getDirectAssistSelection, so a
    // leftover cloud model id never leads their turn.
    const sel = (() => { try { return this.getDirectAssistSelection(); } catch { return null; } })();
    // The gateway seats below read currentModelId directly; behind an Ollama /
    // custom / cURL pick it is stale and names no selected gateway.
    const gatewayIdIsSelection = !this.ownEndpointSelected();
    const selReads = sel ? readsImages(this.visionVerdict(sel), false) : false;
    const selectedDirect = (provider: DirectAssistProvider): string | null =>
      sel && selReads && sel.provider === provider ? sel.model : null;
    const selectedOpenai = selectedDirect('openai');
    const selectedClaude = selectedDirect('claude');
    // `models/gemini-…` is the same model as `gemini-…`.
    const selectedGemini = selectedDirect('gemini')?.replace(/^models\//, '') ?? null;
    const selectedGroq = selectedDirect('groq');
    const fixedGemini = { lite: GEMINI_FLASH_LITE_MODEL, flash: tierModel(ModelFamily.GEMINI_FLASH, 1) || GEMINI_FLASH_MODEL, pro: tierModel(ModelFamily.GEMINI_PRO, 1) || GEMINI_PRO_MODEL };
    const groqVisionModel = selectedGroq && !isRetiredGroqModelId(selectedGroq) ? selectedGroq : GROQ_VISION_MODEL;

    if (!localOnly) {
      if (this.openaiClient) {
        cloud.push({ id: 'openai', name: 'OpenAI', isLocal: false, priority: prio++, ttftTimeoutMs: FLASH_TTFT_MS,
          open: (sig, att) => this.streamWithOpenaiMultimodal(userContent, imagePaths, systemPrompt, tierModel(ModelFamily.OPENAI, att), sig) });
        // …and a rung for the selected model itself, to lead the turn (see
        // `front`), unless it IS the fixed vision model — then that rung leads.
        // The reasoning-model budget: a selected o-series or GPT-6 model takes
        // seconds to its first token where the fixed model takes one.
        if (selectedOpenai && selectedOpenai !== tierModel(ModelFamily.OPENAI, 1)) {
          cloud.push({ id: 'openai_selected', name: `OpenAI (${selectedOpenai})`, isLocal: false, priority: prio++, ttftTimeoutMs: PRO_TTFT_MS,
            open: (sig) => this.streamWithOpenaiMultimodal(userContent, imagePaths, systemPrompt, selectedOpenai, sig) });
        }
      }
      if (this.claudeClient) {
        cloud.push({ id: 'claude', name: 'Claude', isLocal: false, priority: prio++, ttftTimeoutMs: FLASH_TTFT_MS,
          open: (sig, att) => this.streamWithClaudeMultimodal(userContent, imagePaths, systemPrompt, tierModel(ModelFamily.CLAUDE, att), sig) });
        if (selectedClaude && selectedClaude !== tierModel(ModelFamily.CLAUDE, 1)) {
          cloud.push({ id: 'claude_selected', name: `Claude (${selectedClaude})`, isLocal: false, priority: prio++, ttftTimeoutMs: PRO_TTFT_MS,
            open: (sig) => this.streamWithClaudeMultimodal(userContent, imagePaths, systemPrompt, selectedClaude, sig) });
        }
      }
      if (this.client) {
        // Strict serial Gemini cascade (flash-lite → flash → pro), no hedge.
        // flash-lite leads (cheapest/fastest); flash and pro are pure serial
        // fallbacks if the earlier model fails before its first token.
        cloud.push({ id: 'gemini_flash_lite', name: 'Gemini Flash-Lite', isLocal: false, priority: prio++, ttftTimeoutMs: FLASH_TTFT_MS,
          open: (sig) => this.streamWithGeminiModel(userContent, GEMINI_FLASH_LITE_MODEL, imagePaths, systemPrompt, sig, INTERACTIVE_THINKING_BUDGET) });
        cloud.push({ id: 'gemini_flash', name: 'Gemini Flash', isLocal: false, priority: prio++, ttftTimeoutMs: FLASH_TTFT_MS,
          open: (sig, att) => this.streamWithGeminiModel(userContent, tierModel(ModelFamily.GEMINI_FLASH, att) || GEMINI_FLASH_MODEL, imagePaths, systemPrompt, sig) });
        cloud.push({ id: 'gemini_pro', name: 'Gemini Pro', isLocal: false, priority: prio++, ttftTimeoutMs: PRO_TTFT_MS,
          open: (sig, att) => this.streamWithGeminiModel(userContent, tierModel(ModelFamily.GEMINI_PRO, att) || GEMINI_PRO_MODEL, imagePaths, systemPrompt, sig) });
        // A selected Gemini model that is none of the three above.
        if (selectedGemini && !Object.values(fixedGemini).includes(selectedGemini)) {
          cloud.push({ id: 'gemini_selected', name: `Gemini (${selectedGemini})`, isLocal: false, priority: prio++, ttftTimeoutMs: PRO_TTFT_MS,
            open: (sig) => this.streamWithGeminiModel(userContent, selectedGemini, imagePaths, systemPrompt, sig) });
        }
      }
      if (this.groqClient) {
        // The selected Groq model when it reads images, else Groq's vision model.
        // Never a RETIRED selection (qwen3.6 on free and developer tiers): this
        // adapter calls Groq directly, without the successor substitution the
        // text path has, so the retired id 404'd and the one Groq rung was
        // demoted for a day.
        cloud.push({ id: 'groq', name: `Groq (${groqVisionModel})`, isLocal: false, priority: prio++, ttftTimeoutMs: FLASH_TTFT_MS,
          open: (sig) => this.streamWithGroqMultimodal(userContent, imagePaths, systemPrompt, sig, groqVisionModel) });
      }
      if (this.hasNatively()) {
        // Connect budget = the rung's own first-token budget, so the 4s
        // interactive timer never kills a screenshot request; the parallel
        // retry (hedgeWith, NATIVELY_VISION_HEDGE_MS) covers a slow one.
        const openNatively = (sig: AbortSignal) => this.streamWithNatively(userContent, systemPrompt, imagePaths, sig, FLASH_TTFT_MS);
        cloud.push({ id: 'natively', name: 'Natively API', isLocal: false, priority: prio++, ttftTimeoutMs: FLASH_TTFT_MS,
          open: openNatively,
          // Its own id so the primary's breaker does not switch its retry off.
          hedgeWith: { id: 'natively#hedge', name: 'Natively API (parallel retry)', open: openNatively } });
      }
      // OpenAI-compatible gateways. Added 2026-09-03: this chain intercepts EVERY
      // image-bearing request and returns, so a provider missing here can never
      // receive a screenshot no matter what the routing below says — the
      // `imagePaths` argument on the LiteLLM/NIM branches in _streamChatInner was
      // dead code. Verified in a live session: a profile whose only configured
      // provider was a LiteLLM proxy answered every screen question with "all
      // vision models are unavailable… check your API keys (OpenAI, Claude,
      // Gemini, or Groq)" while the proxy recorded zero requests.
      //
      // Only seated when the user has actually SELECTED the gateway model. A
      // gateway fronts arbitrary upstreams and only the user knows whether
      // theirs takes images, so it must not be auto-recruited as a fallback for
      // someone else's turn — but when it is the model they picked, it has to be
      // tried, and the upstream's own error is the honest answer.
      // A model TESTED as text-only (or catalogued so) is not seated (2026-10-01);
      // an untested one seats as before. Same rule for the next three gateways.
      if (gatewayIdIsSelection && this.isLiteLLMModel(this.currentModelId) && this.litellmClient
        && gatewaySeatReadsImages('litellm', this.currentModelId, this.visionFacts({ provider: 'litellm', model: this.currentModelId }))) {
        cloud.push({ id: 'litellm', name: `LiteLLM (${this.currentModelId.replace('litellm/', '')})`, isLocal: false, priority: prio++, ttftTimeoutMs: PRO_TTFT_MS,
          open: (sig) => this.streamWithLiteLLM(userContent, systemPrompt, imagePaths, sig) });
      }
      if (gatewayIdIsSelection && this.isNvidiaNimModel(this.currentModelId) && this.nvidiaNimClient
        && gatewaySeatReadsImages('nvidia_nim', this.currentModelId, this.visionFacts({ provider: 'nvidia_nim', model: this.currentModelId }))) {
        cloud.push({ id: 'nvidia_nim', name: `NVIDIA NIM (${this.currentModelId.replace('nvidia_nim/', '')})`, isLocal: false, priority: prio++, ttftTimeoutMs: PRO_TTFT_MS,
          open: (sig) => this.streamWithNvidiaNim(userContent, systemPrompt, imagePaths, sig) });
      }
      // Same selection rule as the gateways around it, plus one gate none of
      // them can apply: the catalogue says per model whether it reads images.
      // A text-only 9Router model is not seated at all, so the screenshot
      // goes to something that can actually see it instead of burning an
      // attempt and a health mark first.
      if (gatewayIdIsSelection && this.isNinerouterModel(this.currentModelId) && this.ninerouterClient && this.ninerouterModelSupportsVision(this.currentModelId)) {
        cloud.push({ id: 'ninerouter', name: `9Router (${this.ninerouterWireModel(this.currentModelId)})`, isLocal: false, priority: prio++, ttftTimeoutMs: PRO_TTFT_MS,
          open: (sig) => this.streamWithNinerouter(userContent, systemPrompt, imagePaths, sig) });
      }
      // Same rule and the same per-model gate as 9Router: OpenCode's catalogue
      // names the image modalities per model, and a text-only model that
      // receives an image answers HTTP 200 without having read it. Seating it
      // would therefore produce a confident blind answer, not an error the
      // chain can fall over from.
      if (gatewayIdIsSelection && this.isOpencodeModel(this.currentModelId) && this.hasOpencodeCredential()
        && this.opencodeModelSupportsVision(this.currentModelId)) {
        cloud.push({ id: 'opencode', name: `OpenCode (${this.opencodeWireModel(this.currentModelId)})`, isLocal: false, priority: prio++, ttftTimeoutMs: PRO_TTFT_MS,
          open: (sig) => this.streamWithOpencode(userContent, systemPrompt, imagePaths, sig) });
      }
      // Same rule as the two gateways above: only recruited when it is the model
      // the user actually picked. OpenRouter fronts hundreds of upstreams and we
      // cannot know whether someone else's turn should be routed through it.
      // …and, since 2026-10-01, only when OpenRouter's own catalogue does not
      // list the model as text-only: OpenRouter refuses those images (404 "No
      // endpoints found that support image input", which the chain then took for
      // a retired model and demoted for a day). No catalogue yet: seated, as before.
      const openrouterSeatReads = gatewayIdIsSelection && this.isOpenRouterModel(this.currentModelId) && this.openrouterClient
        ? gatewaySeatReadsImages('openrouter', this.currentModelId, this.visionFacts({ provider: 'openrouter', model: this.currentModelId }))
        : null;
      // Skipping the seat on the catalogue's "no": recheck it isn't stale (see
      // directSelectionSupportsImages; a no-op while fresh).
      if (openrouterSeatReads === false) void this.refreshOpenRouterVisionData();
      if (openrouterSeatReads) {
        cloud.push({ id: 'openrouter', name: `OpenRouter (${this.openrouterWireModel(this.currentModelId)})`, isLocal: false, priority: prio++, ttftTimeoutMs: PRO_TTFT_MS,
          open: (sig) => this.streamWithOpenRouter(userContent, systemPrompt, imagePaths, sig) });
      }
      // Same rule again: a gateway is only ever recruited for the model the user
      // picked. It matters more here than for the others — Fluxion's ids are the
      // real vendors' own, so a Fluxion rung seated for someone else's turn would
      // look entirely plausible in the logs while billing the wrong account.
      if (gatewayIdIsSelection && this.isFluxionModel(this.currentModelId) && this.hasFluxionCredential()
        && gatewaySeatReadsImages('fluxion', this.currentModelId, this.visionFacts({ provider: 'fluxion', model: this.currentModelId }))) {
        cloud.push({ id: 'fluxion', name: `Sidrune (${this.fluxionWireModel(this.currentModelId)})`, isLocal: false, priority: prio++, ttftTimeoutMs: PRO_TTFT_MS,
          open: (sig) => this.streamWithFluxion(userContent, systemPrompt, imagePaths, sig) });
      }
      // Fluxion's rule — only the model the user picked — plus 9Router's
      // per-model gate (agentRouterModelSupportsVision): a model that cannot
      // read images is not seated, so a screenshot turn goes to a provider that
      // can see it instead of spending an attempt on one that cannot.
      if (gatewayIdIsSelection && this.isAgentRouterModel(this.currentModelId) && this.hasAgentRouterCredential() && this.agentRouterModelSupportsVision(this.currentModelId)) {
        cloud.push({ id: 'agentrouter', name: `AgentRouter (${agentRouterWireModel(this.currentModelId)})`, isLocal: false, priority: prio++, ttftTimeoutMs: PRO_TTFT_MS,
          open: (sig) => this.streamWithAgentRouter(userContent, systemPrompt, imagePaths, sig) });
      }
      // The same rule as the gateways: a rung only for the model the user
      // picked. The session's 402 flag is honoured, as the text cascade does.
      if (deepseekReads && this.deepseekClient && !this.deepseekPermanentlyDead) {
        // Captured now: the resolver approved THIS model. Read at open time, a
        // switch to Pro before a late attempt would send the image to a model
        // that cannot read it.
        const deepseekModel = this.currentModelId;
        cloud.push({ id: 'deepseek', name: `DeepSeek (${deepseekWireModel(deepseekModel)})`, isLocal: false, priority: prio++, ttftTimeoutMs: PRO_TTFT_MS,
          open: (sig) => this.streamWithDeepseek(userContent, systemPrompt, deepseekModel, sig, imagePaths) });
      }
      // isCodexAvailable() — NOT `codexCliConfig.enabled` — is the gate every
      // other Codex call site uses. It additionally covers the disabled-provider
      // kill switch and "is ChatGPT actually signed in". streamWithCodexCli
      // throws on both, so a looser gate here would not leak anything, but it
      // would seat a provider that is guaranteed to fail: one wasted attempt
      // per request, a bogus unhealthy mark in visionHealth, and a misleading
      // "Codex CLI failed" line in the logs.
      //
      // TTFT: Codex is a reasoning model behind an OAuth hop, so it gets the
      // Pro budget rather than the flash one. A timeout still records it
      // unhealthy and deprioritizes it on later requests — see the note in
      // orderVisionByHealth if that proves too tight in practice.
      if (this.isCodexAvailable()) {
        cloud.push({ id: 'codex-cli', name: `Codex CLI (${this.codexCliConfig.model})`, isLocal: false, priority: prio++, ttftTimeoutMs: PRO_TTFT_MS,
          open: (sig) => this.streamWithCodexCli(userContent, systemPrompt, false, imagePaths, sig) });
      }
      // Antigravity, beside Codex CLI: the panel's other OAuth provider, seated
      // whenever it is signed in rather than only when selected. It was declared
      // vision-capable in the support switch but had no rung here — and this
      // chain intercepts EVERY image-bearing request and returns, so that
      // declaration was unreachable: a user whose selected model was an
      // Antigravity one still had their screenshots answered by somebody else,
      // or refused outright when nothing else was configured.
      const antigravityVisionModel = this.antigravityFallbackModel();
      if (antigravityVisionModel) {
        cloud.push({ id: 'antigravity', name: `Antigravity (${antigravityVisionModel})`, isLocal: false, priority: prio++, ttftTimeoutMs: PRO_TTFT_MS,
          open: (sig) => this.streamWithAntigravity(userContent, systemPrompt, imagePaths, sig, `antigravity:${antigravityVisionModel}`) });
      }
      // "Reads images: Off" (Settings, phase 4) is about the MODEL, whichever
      // rung would send to it. The selection's own rungs and the gateway seats
      // above already asked the resolver; these are the rungs with a fixed
      // model, which never did. Off for Gemini Flash means the Flash fallback
      // does not get a Claude user's screenshot either.
      const fixedRungModel: Record<string, readonly [DirectAssistProvider, string | null | undefined]> = {
        openai: ['openai', tierModel(ModelFamily.OPENAI, 1)],
        claude: ['claude', tierModel(ModelFamily.CLAUDE, 1)],
        gemini_flash_lite: ['gemini', fixedGemini.lite],
        gemini_flash: ['gemini', fixedGemini.flash],
        gemini_pro: ['gemini', fixedGemini.pro],
        groq: ['groq', groqVisionModel],
        natively: ['natively', 'natively'],
        'codex-cli': ['codex-cli', this.getSelectedCodexCliModel()],
        antigravity: ['antigravity', antigravityVisionModel ? `antigravity:${antigravityVisionModel}` : null],
      };
      for (let i = cloud.length - 1; i >= 0; i--) {
        const fixed = fixedRungModel[cloud[i].id];
        if (fixed?.[1] && this.userVisionOverride(fixed[0], fixed[1]) === false) cloud.splice(i, 1);
      }
    }

    // A cloud model id LEFT OVER from before a local selection is not the
    // selection (2026-10-01): setModel keeps currentModelId when Ollama or a
    // custom provider is picked, and the gateway seats above read it raw. So the
    // last gateway model the user had picked was seated — sometimes alone — for
    // a turn they had pointed at a local provider, against the rule written on
    // every one of those seats ("only when it is the model the user picked").
    const localSelection = this.useOllama || !!this.customProvider || !!this.activeCurlProvider;
    if (localSelection) {
      const SELECTED_ONLY = new Set(['litellm', 'nvidia_nim', 'ninerouter', 'openrouter', 'fluxion', 'agentrouter']);
      for (let i = cloud.length - 1; i >= 0; i--) if (SELECTED_ONLY.has(cloud[i].id)) cloud.splice(i, 1);
    }

    // Local providers (always available, including in local-only mode).
    const local: VisionStreamProvider[] = [];
    // Custom provider: only include for vision when it can actually carry an
    // image (explicit multimodal flag, an {{IMAGE_BASE64}} placeholder, or an
    // OpenAI-compatible messages body). Otherwise it would "succeed" while
    // silently dropping the screenshot — worse than skipping it.
    if (this.customProvider && customProviderSupportsVision(this.customProvider)) {
      // Derive local-ness from an explicit flag or a loopback/private cURL host,
      // so a local custom vision endpoint still works in local-only mode.
      const customIsLocal = customProviderIsLocal(this.customProvider);
      if (!localOnly || customIsLocal) {
        local.push({ id: 'custom', name: `Custom (${this.customProvider.name})`, isLocal: customIsLocal, priority: 100,
          open: (sig) => this.streamWithCustom(message, context, imagePaths, systemPrompt, sig) });
      }
    }
    // Ollama: use the resolved vision-capable model (which may differ from the
    // primary text model). If not yet resolved, await the probe so the very first
    // screenshot request finds any installed vision model instead of dead-ending.
    // The wait is bounded (resolveOllamaVisionModelForChain): it runs before ANY
    // provider is seated, cloud included, and an unbounded probe against a hung
    // daemon cost 5s on every screenshot.
    // Not when Ollama is switched off in Settings: selected-but-disabled must
    // not receive the screenshot (streamWithOllama has no such check).
    const ollamaUsable = this.useOllama && !this.isProviderDisabled('ollama');
    let ollamaVisionModel = ollamaUsable ? this.ollamaVisionModel : null;
    if (ollamaUsable && !ollamaVisionModel) {
      try {
        ollamaVisionModel = await this.resolveOllamaVisionModelForChain();
      } catch (err: any) {
        console.warn('[LLMHelper] Failed to probe Ollama vision model:', err?.message || err);
      }
    }
    if (ollamaVisionModel) {
      local.push({ id: 'ollama', name: `Ollama (${ollamaVisionModel})`, isLocal: true, priority: 101,
        open: (sig) => this.streamWithOllama(message, context, systemPrompt, imagePaths, sig, ollamaVisionModel) });
    }

    // ── Assemble the ordered chain ─────────────────────────────────────────
    // Honor an explicit local selection first, then health/speed-sorted cloud,
    // then any remaining local providers as a final fallback.
    const nowMs = Date.now();
    // `front` is the selection's own rung(s). The ordering rule itself lives in
    // visionOrdering.ts (2026-10-01), shared with the screen-reading path from
    // phase 5b: the selection leads unless its breaker is open, then cloud by
    // health, then local. Local-only mode ignores `front` and uses local rungs.
    const front: VisionStreamProvider[] = [];
    if (!localOnly) {
      if (this.useOllama) { const o = local.find(p => p.id === 'ollama'); if (o) front.push(o); }
      if (this.customProvider) { const c = local.find(p => p.id === 'custom'); if (c) front.push(c); }
      // The gateway lines below need no guard: their seats are not added behind
      // an Ollama / custom / cURL pick (gatewayIdIsSelection). Codex's seat is.
      if (gatewayIdIsSelection && this.isCodexCliModel(this.currentModelId)) { const cdx = cloud.find(p => p.id === 'codex-cli'); if (cdx) front.push(cdx); }
      // Same rule as Codex above: the model the user picked leads its own turn,
      // rather than being sorted behind whichever key happens to be fastest.
      if (this.isLiteLLMModel(this.currentModelId)) { const l = cloud.find(p => p.id === 'litellm'); if (l) front.push(l); }
      if (this.isNvidiaNimModel(this.currentModelId)) { const n = cloud.find(p => p.id === 'nvidia_nim'); if (n) front.push(n); }
      if (this.isOpenRouterModel(this.currentModelId)) { const o = cloud.find(p => p.id === 'openrouter'); if (o) front.push(o); }
      if (this.isNinerouterModel(this.currentModelId)) { const n9 = cloud.find(p => p.id === 'ninerouter'); if (n9) front.push(n9); }
      // Fluxion belongs here for a sharper version of the same reason. Its rung
      // IS seated in `cloud`, but at the end of the priority order, and
      // orderVisionByHealth sorts unmeasured providers by ascending priority —
      // so without this line a screenshot turn on a SELECTED Fluxion model was
      // sent to the user's OpenAI/Claude/Gemini/Groq key first. That is the
      // wrong-vendor billing this whole integration is built to prevent, just
      // inverted: the other vendor silently wins the turn the user assigned to
      // the gateway.
      if (this.isFluxionModel(this.currentModelId)) { const f = cloud.find(p => p.id === 'fluxion'); if (f) front.push(f); }
      // Same inversion, same fix: without this a SELECTED AgentRouter Claude
      // model lost its own screenshot turn to whichever vendor key sorted first.
      if (this.isAgentRouterModel(this.currentModelId)) { const ar = cloud.find(p => p.id === 'agentrouter'); if (ar) front.push(ar); }
      // The selected DeepSeek model leads its own turn, like the gateways above.
      if (deepseekSelected) { const ds = cloud.find(p => p.id === 'deepseek'); if (ds) front.push(ds); }
      // A selected DIRECT model leads its own turn too (2026-10-01). Before
      // this, OpenAI (priority 0) answered a Claude, Gemini, Groq or Natively
      // user's screenshot whenever an OpenAI key was present: the vendor the
      // user did NOT choose won the turn. `lead` is a no-op when the rung is
      // not seated (no key, provider switched off).
      const lead = (id: string) => { const p = cloud.find(c => c.id === id); if (p && !front.includes(p)) front.push(p); };
      const seated = (id: string) => cloud.some(c => c.id === id);
      if (selectedOpenai) lead(seated('openai_selected') ? 'openai_selected' : 'openai');
      if (selectedClaude) lead(seated('claude_selected') ? 'claude_selected' : 'claude');
      if (selectedGemini) lead(seated('gemini_selected') ? 'gemini_selected'
        : selectedGemini === fixedGemini.lite ? 'gemini_flash_lite'
        : selectedGemini === fixedGemini.pro ? 'gemini_pro' : 'gemini_flash');
      if (selectedGroq) lead('groq');
      if (sel?.provider === 'natively') lead('natively');
      if (sel?.provider === 'antigravity') lead('antigravity');
      // …and with a local selection only its own rung leads: a stale Codex id
      // must not be front-loaded behind it either.
      if (localSelection) for (let i = front.length - 1; i >= 0; i--) if (front[i].id !== 'ollama' && front[i].id !== 'custom') front.splice(i, 1);
    }
    // A breaker opened by a DIFFERENT selection says nothing about this one.
    // A leading rung's id is the same for every model it can carry
    // (`openai_selected`, `openrouter`, `groq`, …), so a retired or text-only
    // model's demotion — up to a day — would outlive the user picking another
    // model, and their new selection would not lead. A rung that last led for
    // another selection starts clean; one that never led keeps its breaker (the
    // fixed `openai` rung failing as a fallback is about the key, not the pick).
    // (A custom provider keeps its id when its command is edited, so the
    // command is part of what "this selection" means.)
    const selectionKey = sel ? `${sel.provider}|${sel.model}|${this.customProvider?.curlCommand ?? ''}` : '';
    forgetBreakersOfOtherSelections((this.visionLeadSelection ??= new Map()), this.visionHealth, front.map(p => p.id), selectionKey);
    const ordered = orderVisionCandidates({ selected: front, cloud, local, localOnly, health: this.visionHealth, now: nowMs });
    // Natively answers a screenshot first only when it is the Active Model
    // (2026-12-09, as for text answers and the screen pre-pass). Otherwise it
    // follows the user's own healthy cloud rungs, so a screenshot does not
    // spend the plan's AI usage while one of their own keys can read it.
    if (!this.nativelyIsActiveModel() && !front.some(p => p.id === 'natively')) {
      const n = ordered.findIndex(p => p.id === 'natively');
      const cooling = (p: VisionStreamProvider) => (this.visionHealth.get(p.id)?.openUntil ?? 0) > nowMs;
      if (n >= 0 && !cooling(ordered[n])) {
        const [nat] = ordered.splice(n, 1);
        let at = 0;
        ordered.forEach((p, i) => { if (!p.isLocal && !cooling(p)) at = i + 1; });
        ordered.splice(Math.max(at, Math.min(n, ordered.length)), 0, nat);
      }
    }

    // A LEADING selection is retried less than a fallback (2026-10-01). The
    // engine retries a transient failure up to three times per rung; with the
    // selection first that put a slow or unreachable selected provider between
    // the user and every fallback (measured: Natively unreachable, three 4 s
    // connect timeouts, ~16 s before another provider answered).
    //   • a `<vendor>_selected` rung: ONE attempt — its retry is the vendor's
    //     fixed vision model, which follows on the same key;
    //   • any other leading selection: TWO.
    // Only when something healthy sits behind it: a rung that is the user's
    // only chance keeps the full attempts. A selection that is not leading
    // (breaker open, or local-only mode dropped it) is not touched.
    const isCooling = (p: VisionStreamProvider) => (this.visionHealth.get(p.id)?.openUntil ?? 0) > nowMs;
    const leading = front.filter(p => ordered.includes(p) && (p.isLocal || !isCooling(p)));
    if (leading.length > 0 && ordered.some(p => !leading.includes(p) && !isCooling(p))) {
      for (const p of leading) {
        // A hedged rung's second request is its parallel retry, so it gets
        // one attempt, and gives up early enough for the spare to answer.
        if (p.hedgeWith) {
          p.maxAttempts = 1;
          p.ttftTimeoutMs = Math.min(p.ttftTimeoutMs ?? NATIVELY_VISION_TTFT_WITH_SPARE_MS, NATIVELY_VISION_TTFT_WITH_SPARE_MS);
          continue;
        }
        p.maxAttempts = p.id.endsWith('_selected') ? 1 : 2;
      }
    }

    if (ordered.length === 0) {
      // Nothing can read this screenshot. If that is only because the selected
      // model has never been tested, test it now: a pass is saved, the resolver
      // then says yes, and ONE rebuild seats its rung. Anything else — a fail,
      // a slow test, a private mode — falls through to the messages below, and
      // the screenshot is not sent.
      if (!retested && await this.testSelectedVisionNow()) return this.buildVisionChain(req, true);
      // Local-only mode seats local providers only, so the cloud advice below
      // (add an OpenAI/Claude/Gemini/Groq key) would send the user to providers
      // this mode refuses to use (2026-10-01).
      if (localOnly) {
        // Worded as "not found", not "not installed": the chain is also empty
        // when Ollama isn't the selected provider or its daemon didn't answer
        // the probe in time, and those users already have the model.
        throw new Error('No vision-capable provider configured. Local-only mode is on and no local model that reads images was found — select an Ollama vision model (for example qwen2.5vl, llama3.2-vision or gemma3), check that Ollama is running, or turn off local-only mode.');
      }
      // Name the gateway when that is what the user actually configured. The
      // flat "add an OpenAI/Claude/Gemini/Groq key" text was the only thing a
      // LiteLLM-only user ever saw for a screen question, and it pointed them at
      // four providers they had deliberately not set up.
      const gateway = this.isLiteLLMModel(this.currentModelId) ? 'LiteLLM proxy'
        : this.isNvidiaNimModel(this.currentModelId) ? 'NVIDIA NIM endpoint'
        : this.isOpenRouterModel(this.currentModelId) ? 'OpenRouter gateway'
        : this.isFluxionModel(this.currentModelId) ? 'Sidrune AI gateway'
        : this.isAgentRouterModel(this.currentModelId) ? 'AgentRouter gateway'
        : null;
      // …unless that id is left over from before a local selection (see
      // `localSelection` above): then no gateway is "the selected" one.
      const selectedGateway = localSelection ? null : gateway;
      // The selected model is switched to "Reads images: Off" in Settings and
      // nothing else can read the screenshot: say so, before any message that
      // would blame the model or the provider (phase 4).
      if (sel && this.visionVerdict(sel).source === 'override' && this.visionVerdict(sel).reads === 'no') {
        throw new Error(`No vision-capable provider configured. "Reads images" is switched off for the selected model (${visionWireModel(sel.provider, sel.model)}) in Settings › AI Providers. Switch it back to Auto or On, or add another vision provider in Settings.`);
      }
      // OpenRouter's own catalogue said this model is text-only, so "check the
      // proxy is reachable" would be the wrong advice (2026-10-01).
      if (!localSelection && this.isOpenRouterModel(this.currentModelId) && storedVisionAnswer('openrouter', this.currentModelId) === false) {
        throw new Error(`No vision-capable provider configured. The selected OpenRouter model (${this.openrouterWireModel(this.currentModelId)}) can't read screenshots — OpenRouter lists it as text-only. Pick an OpenRouter model that can, or add another vision provider in Settings.`);
      }
      // A selected DeepSeek model that does not read images (Pro), and nothing
      // else configured: name the model and the one that can (2026-10-01).
      if (deepseekSelected && !deepseekReads) {
        throw new Error(`No vision-capable provider configured. The selected DeepSeek model (${deepseekWireModel(this.currentModelId)}) can't read screenshots — DeepSeek Flash can. Pick DeepSeek Flash, or add another vision provider in Settings.`);
      }
      // A gateway model the one-time image test found text-only: say that. The
      // generic text below ("check the proxy is reachable") is the wrong advice
      // for a model that answered the test and could not read the image.
      if (selectedGateway && sel && storedVisionTest(sel.provider, sel.model, this.visionStoreBaseURL(sel.provider))?.reads === false) {
        throw new Error(`No vision-capable provider configured. The selected ${selectedGateway} model can't read screenshots — Natively tested it with an image and it could not read it. Pick a model that can, or add another vision provider in Settings.`);
      }
      // AgentRouter is a hosted service with a fixed catalogue, so "check the
      // proxy is reachable" is the wrong advice there: the only way to land
      // here is a selected model that does not read images.
      if (!localSelection && this.isAgentRouterModel(this.currentModelId)) {
        throw new Error(`No vision-capable provider configured. The selected AgentRouter model (${agentRouterWireModel(this.currentModelId)}) can't read screenshots — pick an AgentRouter model that can, or add another vision provider in Settings.`);
      }
      throw new Error(selectedGateway
        ? `No vision-capable provider configured. The selected ${selectedGateway} model is not available for images — check the proxy is reachable and the model is still configured, or add another vision provider in Settings.`
        : 'No vision-capable provider configured. Add an API key (OpenAI, Claude, Gemini, or Groq) or enable a vision-capable Ollama model in Settings.');
    }

    return ordered;
  }

  /**
   * Universal Stream Chat - Routes to correct provider based on currentModelId
   */
  /**
   * Resolve the Gemini thinking budget for an answer type. Coding/DSA/system-
   * design/debugging get a small reasoning budget (correctness on hard
   * problems); everything else gets 0 (fastest TTFT). Callers pass the result
   * as the trailing arg to streamChat. Keeps the speed/quality policy in one
   * place so call sites don't hardcode magic numbers.
   */
  public thinkingBudgetForAnswerType(isCodingLike: boolean): number {
    return isCodingLike ? CODING_THINKING_BUDGET : INTERACTIVE_THINKING_BUDGET;
  }

  /**
   * Public streaming entry point. Wraps the inner streamChat generator with
   * a token-level dash filter (em / en / sentence-connector hyphen → comma)
   * so the renderer never displays the AI-tell punctuation that the prompt
   * rules ban but providers emit anyway. Single-place backstop.
   */
  public async * streamChat(
    ...args: Parameters<LLMHelper['_streamChatInner']>
  ): AsyncGenerator<string, void, unknown> {
    // Callers that need to know whether the turn completed use
    // streamChatWithOutcome; this overload discards the outcome so the nine
    // existing call sites are untouched.
    yield* this._streamChatTracked({ truncated: false }, undefined, ...args);
  }

  /**
   * streamChat for BATCH generations that are legitimately longer than a live
   * answer. Identical except for the runaway ceiling — see
   * MAX_SUMMARY_OUTPUT_CHARS for why the live cap must not apply here.
   */
  public streamChatLongForm(
    ...args: Parameters<LLMHelper['_streamChatInner']>
  ): { stream: AsyncGenerator<string, void, unknown>; outcome: StreamOutcome } {
    const outcome: StreamOutcome = { truncated: false };
    return { stream: this._streamChatTracked(outcome, 'long_form', ...args), outcome };
  }

  /**
   * streamChat plus an out-of-band completion outcome.
   *
   * A stream that stops early (a provider failing after its first token, or the
   * runaway output cap) ends by RETURNING, so `for await` sees an ordinary
   * completion — deliberately, because throwing would make every consumer's
   * existing catch reclassify a partial answer as a failed generation.
   *
   * The cost of that choice was silent: the 2026-08-12 fix left a truncated
   * answer indistinguishable from a complete one, so consumers stored it as
   * conversation history. It then became the antecedent for the NEXT turn's
   * referent resolution and went into the memory/summary sinks — the same class
   * of bug as "(referring to: Makefile)", bad state poisoning a later turn.
   *
   * Read `outcome.truncated` AFTER the stream finishes. It is populated by the
   * time the generator completes, never before.
   */
  public streamChatWithOutcome(
    ...args: Parameters<LLMHelper['_streamChatInner']>
  ): { stream: AsyncGenerator<string, void, unknown>; outcome: StreamOutcome } {
    const outcome: StreamOutcome = { truncated: false };
    return { stream: this._streamChatTracked(outcome, undefined, ...args), outcome };
  }

  private async * _streamChatTracked(
    outcome: StreamOutcome,
    profile: 'long_form' | undefined,
    ...args: Parameters<LLMHelper['_streamChatInner']>
  ): AsyncGenerator<string, void, unknown> {
    const { StreamingDashReducer } = await import('./llm/postProcessor');
    const { StreamingReasoningFilter } = await import('./llm/reasoningTagFilter');
    const { StreamingCalcFilter, verifyCalcScratch } = await import('./llm/calcScratch');
    // Per-stream reasoning-tag filter. Runs BEFORE the dash reducer so a think
    // block can never enter the reducer's fenced-code state machine (a ``` inside
    // the model's reasoning would otherwise leave it convinced the rest of the
    // answer is code). Applied HERE for the same reason the output cap is: it is
    // the one point every provider's chunks pass through, so a future model swap
    // on ANY provider cannot re-arm the 2026-09-03 leak the way the 2026-08-23
    // Groq llama→qwen3.6 swap did. See reasoningTagFilter.ts.
    const reasoningFilter = new StreamingReasoningFilter();
    // The hidden [[CALC]] working the composer asks for on arithmetic turns
    // (llm/calcScratch.ts). Runs after the reasoning filter, before the dash
    // reducer, at this one point every provider passes through, so no surface
    // shows or stores it. Leading-only; any other answer passes untouched.
    const calcFilter = new StreamingCalcFilter();
    const visibleOf = (text: string): string => (text ? calcFilter.feed(text) : '');
    const flushFilters = (): string => {
      const tail = calcFilter.feed(reasoningFilter.finish()) + calcFilter.finish();
      if (calcFilter.scratch !== null) {
        outcome.calcScratch = calcFilter.scratch;
        try {
          const v = verifyCalcScratch(calcFilter.scratch);
          console.log(`[CalcScratch] ${v.checked} step(s) checked, ${v.mismatches} mismatch(es)`);
          if (v.mismatches > 0) for (const l of v.lines.filter((x) => x.ok === false)) console.warn(`[CalcScratch] mismatch: ${l.line} (computes ${l.computed})`);
        } catch { /* observe-only */ }
      }
      return tail;
    };
    // Per-stream stateful reducer: tracks fenced-code (```) state ACROSS chunks
    // so a code block streamed over many chunks is never dash-mangled (the old
    // stateless reducer turned `nums[i] - 1` into `nums[i], 1`). It also skips
    // inline code/math and only rewrites a true prose connector.
    const dashReducer = new StreamingDashReducer();
    // Pull the optional abort signal (always the last positional arg).
    // Use `instanceof AbortSignal` rather than duck-typing — duck-typing on
    // `.aborted` is ambiguous because future params (extraDataScopes, options
    // objects) could accidentally satisfy the shape. instanceof is exact and
    // requires Node ≥17 (Electron's runtime is well past that).
    // Find the AbortSignal anywhere in args (position-independent) so adding a
    // trailing `thinkingBudget` arg below doesn't hide it from the abort check.
    const abortSignal = args.find((a): a is AbortSignal => a instanceof AbortSignal);
    // Runaway bound. Applied HERE, at the single public entry point, so it
    // covers every provider — the wrapped fall-through sites and the ones that
    // return unconditionally (Ollama, OpenAI, Claude, DeepSeek, LiteLLM) alike.
    // See MAX_STREAM_OUTPUT_CHARS for why this is a character cap and not a
    // wall-clock one, and why it is defence in depth rather than the real fix.
    // The ceiling is per-SURFACE: the live cap is calibrated from what_to_answer
    // answers and is far too tight for a whole-meeting summary, which the batch
    // callers reach through streamChatLongForm.
    // Loaded TOGETHER: the two imports are independent, so awaiting them in
    // sequence costs an extra microtask hop on every streamed turn for nothing
    // (react-doctor server-sequential-independent-await). This is the hot path —
    // every answer passes through it.
    const [
      { MAX_STREAM_OUTPUT_CHARS, MAX_SUMMARY_OUTPUT_CHARS },
      { testOutputCharCeiling },
    ] = await Promise.all([
      import('./llm/liveDeadlines'),
      import('./llm/streamFaultInjection'),
    ]);
    // Test switch (dev-only, opt-in) lets the cap be provoked without waiting
    // for a model to actually loop. Null in any packaged build.
    const outputCeiling = testOutputCharCeiling()
      ?? (profile === 'long_form' ? MAX_SUMMARY_OUTPUT_CHARS : MAX_STREAM_OUTPUT_CHARS);
    let emittedChars = 0;
    // A stuck answer ends on its repetition, long before the length cap (2026-10-04).
    const { RepetitionGuard } = await import('./llm/repetitionGuard');
    const repetition = new RepetitionGuard();
    for await (const chunk of this._streamChatInner(...args)) {
      if (abortSignal?.aborted) return;
      // Strip the internal truncation marker before anything downstream sees
      // it. This is the ONLY place it is consumed; see TRUNCATION_SENTINEL.
      if (chunk === LLMHelper.TRUNCATION_SENTINEL) {
        outcome.truncated = true;
        outcome.reason = 'provider_failed_after_first_token';
        // Release anything the reasoning filter is still holding. A provider
        // that dies mid-think-block would otherwise end the turn blank.
        const held = flushFilters();
        if (held) yield dashReducer.reduce(held);
        return;
      }
      // May be empty (the filter is holding a partial tag) — never yield an
      // empty chunk, or trackCommit's non-empty predicate sees needless churn.
      const visible = visibleOf(reasoningFilter.feed(chunk));
      if (visible) yield dashReducer.reduce(visible);
      // Count what the USER actually receives against the runaway cap. Charging
      // suppressed reasoning to the ceiling would end long answers early on a
      // thinking model for output nobody saw.
      emittedChars += visible.length;
      if (emittedChars > outputCeiling) {
        outcome.truncated = true;
        outcome.reason = 'output_cap_reached';
        // End the stream the same way a post-commit provider failure now does —
        // return, never throw — so the consumer sees one consistent shape for
        // "this stream stopped early".
        console.warn(
          `[LLMHelper] Stream exceeded the ${profile === 'long_form' ? 'long-form' : 'live'} output cap (${emittedChars} > ${outputCeiling}) — ending the turn. The model is not converging.`,
        );
        return;
      }
      if (repetition.feed(visible)) {
        outcome.truncated = true;
        outcome.reason = 'output_repetition';
        console.warn(`[LLMHelper] Stream is repeating itself (${emittedChars} chars) — ending the turn.`);
        return;
      }
    }
    // Normal completion. Flush a block the model opened and never closed —
    // showing its reasoning beats showing an empty answer.
    const tail = flushFilters();
    if (tail) yield dashReducer.reduce(tail);
  }

  /**
   * Internal end-of-stream marker meaning "this turn stopped early".
   *
   * `_streamChatInner` has EIGHT places where a post-commit provider failure
   * ends the turn by returning (see trackCommit). From outside, an early return
   * and a normal completion are indistinguishable — which is exactly the hole
   * the 2026-08-12 fix left: the consumer stored a truncated answer as
   * conversation history with no idea it was incomplete, and that answer then
   * became the antecedent for the NEXT turn's referent resolution.
   *
   * A sentinel chunk is used rather than a signature change because
   * `_streamChatInner` has exactly ONE caller — `streamChat`, below — which
   * strips it. It can never reach a consumer. The alternatives were worse:
   * threading an outcome object needs `Parameters<_streamChatInner>` surgery
   * across every call site, an instance field races between concurrent streams
   * (WTA and manual chat run together), and switching back to throwing would
   * make all nine consumers' existing catch blocks reclassify a partial answer
   * as a failed generation.
   *
   * U+E010/U+E011 are private-use codepoints: no provider emits them, and the
   * placeholder system already relies on this property (U+E002/U+E003).
   */
  private static readonly TRUNCATION_SENTINEL = '\uE010__NATIVELY_STREAM_TRUNCATED__\uE011';

  /**
   * Commit-point tracking for provider fall-through.
   *
   * `yield*` cannot be undone. Once a delegated provider stream has yielded a
   * non-empty chunk, the consumer has already painted it, so a LATER failure in
   * that same provider must NOT fall through to another provider — the next one
   * starts from scratch and its answer is appended to the partial, producing one
   * truncated answer immediately followed by a second, different, complete one.
   *
   * Live capture 2026-08-12 (what_to_answer, Natively fast-mode):
   *   stream 1  tokens 8047  chars 22871  -> ai_unavailable during_stream
   *   stream 2                chars  2342  (fell through, fresh answer)
   *   stored assistant message           25210  ≈ 22871 + 2342 − trim
   *
   * The vision path already documents and implements this rule (see the
   * "commit point" note above streamVisionWithFallback and `committedProvider`):
   * a failure after commit ends the stream gracefully rather than switching.
   * The text path had the rule written down but never applied at its
   * catch-and-continue sites. This helper is how those sites observe it.
   *
   * The emptiness predicate is deliberately identical to the vision path's
   * (`typeof tok === 'string' && tok.trim().length > 0`) so the two cannot drift:
   * whitespace-only preamble does not commit, real text does.
   */
  /**
   * Total-output bound, shared by every public streaming entry point.
   *
   * Code review 2026-08-12: the original cap lived inline in `streamChat` and
   * its comment claimed "streamChat is the single point every chunk passes
   * through". That was FALSE — `streamChatWithGemini` is a second public
   * generator that never touches `streamChat`, and RAGManager consumes it
   * directly (RAGManager.ts:281,312) guarded only by RAG_STREAM_STALL_MS. Like
   * every other time-based guard, a stall deadline cannot catch a runaway,
   * which is fast by definition — so the doc-grounded/RAG generation path was
   * completely unbounded by the very fix meant to bound it.
   *
   * `state` is caller-owned so a retry loop accumulates across attempts rather
   * than resetting the budget on every rung.
   */
  private async * capOutput(
    inner: AsyncGenerator<string, void, unknown>,
    state: { chars: number; truncated?: boolean },
    label: string,
  ): AsyncGenerator<string, void, unknown> {
    // Same independent-await pair as streamChat above — one Promise.all rather
    // than two sequential awaits on the per-chunk cap path.
    const [{ MAX_STREAM_OUTPUT_CHARS }, { testOutputCharCeiling }] = await Promise.all([
      import('./llm/liveDeadlines'),
      import('./llm/streamFaultInjection'),
    ]);
    const ceiling = testOutputCharCeiling() ?? MAX_STREAM_OUTPUT_CHARS;
    const { RepetitionGuard } = await import('./llm/repetitionGuard');
    const repetition = new RepetitionGuard();
    for await (const chunk of inner) {
      yield chunk;
      state.chars += typeof chunk === 'string' ? chunk.length : 0;
      if (typeof chunk === 'string' && repetition.feed(chunk)) {
        console.warn(`[LLMHelper] ${label} is repeating itself (${state.chars} chars) — ending the turn.`);
        state.truncated = true;
        return;
      }
      if (state.chars > ceiling) {
        console.warn(
          `[LLMHelper] ${label} exceeded MAX_STREAM_OUTPUT_CHARS (${state.chars} > ${ceiling}) — ending the turn. The model is not converging.`,
        );
        // Ending by RETURN is indistinguishable from a normal completion to the
        // delegating `yield*`, so the caller logged a capped stream as a
        // success. Record it on the caller-owned state instead (a sentinel
        // cannot be used here: this generator is consumed directly by
        // RAGManager, not via streamChat, so it would leak into the output).
        state.truncated = true;
        return;
      }
    }
  }

  private async * trackCommit(
    inner: AsyncGenerator<string, void, unknown>,
    state: { emitted: boolean },
  ): AsyncGenerator<string, void, unknown> {
    // Test-only fault, three-gated and off unless explicitly requested; a
    // packaged build ignores it entirely. See streamFaultInjection.ts.
    const { failStreamAfterChars, InjectedStreamFault } = await import('./llm/streamFaultInjection');
    const failAfter = failStreamAfterChars();
    let seen = 0;

    for await (const tok of inner) {
      if (!state.emitted && typeof tok === 'string' && tok.trim().length > 0) {
        state.emitted = true;
      }
      yield tok;
      if (failAfter !== null) {
        seen += typeof tok === 'string' ? tok.length : 0;
        if (seen >= failAfter) {
          // Thrown AFTER the yield on purpose: the point is a provider that
          // dies once output is already on screen, which is precisely the case
          // the fall-through guard exists for.
          console.warn(`[LLMHelper] INJECTING mid-stream fault after ${seen} chars (test switch)`);
          throw new InjectedStreamFault(seen);
        }
      }
    }
  }

  private async * _streamChatInner(
    message: string,
    imagePaths?: string[],
    context?: string,
    systemPromptOverride?: string, // Optional override (defaults to HARD_SYSTEM_PROMPT)
    ignoreKnowledgeMode: boolean = false,
    skipModeInjection: boolean = false,
    extraDataScopes: ProviderDataScope[] = [],
    // Optional: caller-supplied AbortSignal. When the consumer aborts (e.g.,
    // user typed a new question superseding this stream, or pressed Escape),
    // we stop yielding so the renderer doesn't keep painting tokens from a
    // request the user has moved past. Providers themselves may continue
    // running to completion (each is bounded by its own per-call timeout —
    // worst-case ~60s for Gemini Pro) but their tokens are dropped at the
    // generator boundary so no UI work or downstream state mutation occurs.
    abortSignal?: AbortSignal,
    // Optional Gemini thinking budget (tokens). Defaults to the fast interactive
    // value (0 = off). Coding/DSA callers pass CODING_THINKING_BUDGET so hard
    // problems get a small amount of reasoning without the slow dynamic default.
    // Threaded only to the Gemini streamers (other providers ignore it).
    thinkingBudget: number = INTERACTIVE_THINKING_BUDGET,
    // D1/R1: optional routing decision from a caller that already computed an
    // AnswerPlan. When present, the in-stream profile/mode injection below
    // HONORS it (skip profile for resume-forbidden answers; scope custom context
    // by the real answer type). Absent → legacy behavior (no change).
    routeOptions?: StreamRouteOptions
  ): AsyncGenerator<string, void, unknown> {
    // OKF Phase 1 (F7 fix): capture the caller-supplied `context` BEFORE the
    // mode-injection block below mutates it by prepending modeContextBlock.
    // For document-grounded answers this is the sanitized rolling-transcript
    // snapshot (already stripped of prior-assistant turns by ipcHandlers.ts's
    // stripPriorAssistantTurns) — passed through to
    // buildDocumentGroundedUserContent as `priorContext`, explicitly labeled
    // "for pronoun resolution only" so it can never be mistaken for document
    // evidence.
    const callerSuppliedContextForPriorResolution = context;

    // RC1 FIX (Profile Intelligence production-fix round 2, 2026-07-05): capture
    // whether the CALLER originally passed CHAT_MODE_PROMPT (manual chat's
    // "universal override") BEFORE the knowledge-intercept block below can
    // reassign `systemPromptOverride` to the profile grounding's own system
    // prompt (line ~4249, `knowledgeResult.systemPromptInjection`). The
    // ACTIVE MODE injection guard further down (`isUniversalOverride`) used to
    // re-derive this from the (by-then-mutated) `systemPromptOverride`
    // variable via a strict `=== CHAT_MODE_PROMPT` identity check — which is
    // ALWAYS false once the knowledge intercept has replaced the prompt, even
    // though the call is still, semantically, a manual-chat "universal
    // override" call. That silently let the ACTIVE MODE's full system prompt
    // (e.g. MODE_LOOKING_FOR_WORK_PROMPT, 42.8k chars, containing the
    // "Nothing actionable right now." escape-hatch instruction meant ONLY for
    // the live WhatToAnswer no-op path) get appended onto every manual-chat
    // profile answer whenever a "Looking for work" (or any other built-in)
    // mode was active — even though the model had the real profile evidence
    // in context. Root cause confirmed live: for "What was the latency you
    // achieved on the pixel-streaming pipeline at Aetherbot?" (profile
    // evidence present, sub-80ms is on the resume), the assembled sysPrompt
    // was 43,948 chars — CHAT_MODE_PROMPT (5,545) plus the knowledge system
    // prompt (~5,625) plus MODE_LOOKING_FOR_WORK_PROMPT's stripped suffix
    // (~32,778) — and the model took the "Nothing actionable" escape hatch
    // instead of answering from the evidence it had. Captured ONCE, here,
    // before any reassignment, so the mode-injection skip decision reflects
    // the caller's TRUE original intent regardless of what happens to
    // `systemPromptOverride` in between.
    // ── PROMPT SYSTEM V2 (flag promptSystemV2, default OFF) ──────────────────
    // When the flag is ON and the caller passed no override, the composed v2
    // 'answer' prompt becomes the base — every downstream `systemPromptOverride
    // || <PROVIDER>_SYSTEM_PROMPT` default then collapses to the one provider-
    // neutral prompt. A v2-composed prompt already CONTAINS the active mode's
    // contract, so it is treated exactly like a universal override below (no
    // 23–45k ## ACTIVE MODE template suffix on top) — except that custom-mode
    // pinned instructions and mode context retrieval still apply unchanged.
    // Flag OFF → callerPassedV2Prompt stays false and nothing here runs.
    let callerPassedV2Prompt = false;
    // A v2 prompt a caller appended a rule to (Recap's and FollowUp's source
    // contract, a diagram rule) is no longer the registered string, so
    // callerPassedV2Prompt is false for it, yet it still carries the v2 core
    // and the active mode's contract. Only the template append below reads
    // this; the mode-injection skip decision is unchanged.
    let callerPromptCarriesV2Core = false;
    try {
      const { isPromptSystemV2Enabled, resolveV2SystemPrompt, isV2ComposedPrompt, carriesV2Core, v2TierForPromptTier } = require('./llm/promptSystemV2');
      if (isPromptSystemV2Enabled()) {
        if (!systemPromptOverride) {
          systemPromptOverride = resolveV2SystemPrompt({
            action: 'answer',
            tier: v2TierForPromptTier(this.getPromptTier()),
            // Universal coding contract: attach when the routed answer type is
            // coding-shaped, regardless of the active mode (2026-08-02). The
            // contract SHAPE, an explicit user format request, and a code
            // template already present in the message ride along from the one
            // shared resolver (.audit/coding-template-audit-2026-08-18.md).
            ...(() => {
              try {
                const { resolveCodingPromptSignals, isImageCodingAsk, screenPromotedCodingSignals } = require('./llm/codingPromptSignals') as typeof import('./llm/codingPromptSignals');
                const resolved = resolveCodingPromptSignals({ answerType: routeOptions?.answerType, question: message });
                // Attached-screenshot promotion (2026-08-19 channel audit): a
                // message with an image whose text only points at it ("solve
                // this", or nothing) is about the image; without this, a
                // screenshotted coding problem sent through the legacy chat
                // transport answered in prose. The contract's applicability
                // boundary skips non-coding screenshots.
                if (!resolved.codingTask
                    && (imagePaths?.length ?? 0) > 0
                    && isImageCodingAsk(message)) {
                  // The screenshot grounds the problem; the words decide the shape.
                  return screenPromotedCodingSignals(message);
                }
                return resolved;
              } catch { return { codingTask: false }; }
            })(),
            // Universal diagram contract, same principle (2026-10-01): a caller
            // that passed no system prompt still gets the diagram shape for a
            // design question. This transport has no session, so it never
            // sees a design on the table — fresh design asks only.
            diagram: (() => {
              try {
                const { selfComposedDiagramSignals } = require('./llm/diagramPromptSignals') as typeof import('./llm/diagramPromptSignals');
                // A caller with a session has already decided, design on the table included.
                if (routeOptions && routeOptions.diagramSignals !== undefined) return routeOptions.diagramSignals as ReturnType<typeof selfComposedDiagramSignals>;
                return selfComposedDiagramSignals(message, routeOptions?.answerType, (imagePaths?.length ?? 0) > 0);
              } catch { return null; }
            })(),
          }) ?? systemPromptOverride;
        }
        callerPassedV2Prompt = isV2ComposedPrompt(systemPromptOverride);
        callerPromptCarriesV2Core = carriesV2Core(systemPromptOverride);
      }
    } catch { /* non-fatal: legacy prompt selection */ }

    const callerOriginallyPassedUniversalOverride = callerPassedV2Prompt || (!!systemPromptOverride && (
      systemPromptOverride === UNIVERSAL_SYSTEM_PROMPT ||
      systemPromptOverride === UNIVERSAL_ANSWER_PROMPT ||
      systemPromptOverride === UNIVERSAL_WHAT_TO_ANSWER_PROMPT ||
      systemPromptOverride === UNIVERSAL_RECAP_PROMPT ||
      systemPromptOverride === UNIVERSAL_FOLLOWUP_PROMPT ||
      systemPromptOverride === UNIVERSAL_FOLLOW_UP_QUESTIONS_PROMPT ||
      systemPromptOverride === UNIVERSAL_ASSIST_PROMPT ||
      systemPromptOverride === CHAT_MODE_PROMPT ||
      TINY_PROMPTS_SET.has(systemPromptOverride)
    ));

    // Stage timer (gated): isolates pre-stream work (knowledge intercept,
    // cache create) from provider TTFT. Set MEASURE_LATENCY=true to see it.
    const _t0 = Date.now();
    const _measure = (() => { try { return process.env.MEASURE_LATENCY === 'true' || process.env.PI_LATENCY_TRACE === 'true'; } catch { return false; } })();
    const _stage = (label: string) => { if (_measure) console.log(`[LLMHelper.stream] +${Date.now() - _t0}ms  ${label}`); };

    // ============================================================
    // KNOWLEDGE MODE INTERCEPT (Streaming)
    // Runs in Fast Response Mode too (2026-09-26). It used to be skipped there,
    // which DROPPED the orchestrator's `feedForDepthScoring` call, the
    // `isIntroQuestion` identity recall, the persona `systemPromptInjection`
    // and the live negotiation-coaching short-circuit (audit #4) — acceptable
    // while fast mode meant a Groq few, not once any user can switch it on.
    // Its output lands in `systemPromptOverride` and `context`, which the fast
    // path reads like every other rung, so a fast answer carries the profile.
    // The non-streaming path never skipped it.
    // ============================================================
    const documentGroundedCustomModeActive = (() => {
      try {
        const { ModesManager } = require('./services/ModesManager');
        // Grounding-campaign3 (2026-07-23): consult the t0-pinned mode id from
        // the route options when the caller supplied one. The route's pin keeps
        // LLMHelper's always-on document-grounded retrieval reading the SAME
        // mode the request was planned against even when a mid-request
        // `modes:set-active` lands while the request is parked at an await.
        const mm = ModesManager.getInstance();
        const pin = routeOptions?.pinnedModeId ?? null;
        return mm.getActiveModeDocumentGroundingInfo?.(pin ?? undefined).documentGroundedCustomModeActive === true;
      } catch { return false; }
    })();
    // Defect C (2026-08-01): the log now reports the EXPLICIT strictness flag —
    // this line fired on every default Team Meet/Lecture session (template seed
    // = reference_files_primary) and was the primary runtime evidence of the
    // misclassification. `retrievalRequired` was a hardcoded literal.
    const strictDocGroundedForLog = (() => {
      try {
        const { ModesManager } = require('./services/ModesManager');
        const pin = routeOptions?.pinnedModeId ?? null;
        return ModesManager.getInstance().getActiveModeDocumentGroundingInfo?.(pin ?? undefined).strictDocumentGroundedActive === true;
      } catch { return false; }
    })();
    if (strictDocGroundedForLog) {
      console.log('[LLMHelper.stream] Generic bypass disabled: strict document-grounded mode active', {
        genericBypassDisabledReason: 'strict_document_grounded_mode',
        retrievalRequired: true,
      });
    }
    // PI gate (2026-09-30): last, so the mode lookup is paid only when the
    // intercept would otherwise run. See isProfileIntelligenceAllowedForTurn.
    const shouldRunKnowledge = !ignoreKnowledgeMode &&
      !documentGroundedCustomModeActive &&
      this.knowledgeOrchestrator?.isKnowledgeMode() &&
      this.isProfileIntelligenceAllowedForTurn(routeOptions?.pinnedModeId);

    // D1/R1: a resume-forbidden answer type (coding/technical/sales/lecture,
    // spec §8.3) gets NO profile. We still run the depth scorer (kept
    // unconditional) but SUPPRESS the profile injection (intro shortcut + persona
    // + contextBlock) below. Defence-in-depth on top of the orchestrator's own
    // applyFullProfileGrounding gate; absent route options → allowed (legacy).
    const profileInjectionAllowed = profileInterceptAllowedByRoute(routeOptions);

    // DOCUMENT-GROUNDED custom-mode manual chat (streaming path): same fix as the
    // non-streaming path above — the generic knowledge intercept is gated off for
    // document-grounded modes, so the manual stream must surface the uploaded
    // reference files directly. Otherwise the model says "please upload your
    // document" even though the files are indexed and the user just typed into
    // the regular chat expecting grounded answers.
    const contextOsGovernedDocumentTurn = Boolean(
      (routeOptions?.contextOsGeneration as import('./intelligence/context-os').ContextOsGenerationContext | undefined)?.govern,
    );
    // Context Intelligence V3 (2026-07-31): a V3-owned turn arrives with prompts
    // composed end-to-end by the decision layer — scope/version/claim-authority
    // filtered evidence, frozen decision. Every injection or reshape below this
    // point would ride UNFILTERED content in around that evidence (this block's
    // fresh retrieval; shapeDocumentGroundedSystemPrompt; the doc-grounded
    // userContent wrapping; the Context OS govern substitution, which replaces
    // V3's user prompt wholesale). LLMHelper is transport for these turns.
    const v3OwnedTurn = routeOptions?.v3Owned === true;
    if (documentGroundedCustomModeActive && !contextOsGovernedDocumentTurn && !v3OwnedTurn) {
      try {
        const { ModesManager } = require('./services/ModesManager');
        const mm = ModesManager.getInstance();
        // Same t0 pin as above — retrieve from the SAME mode the request was
        // planned against, never the live mode that may have switched during
        // an await (security audit 2026-07-23: unpinned live retrieval leaked
        // a different mode's documents into an answer scoped to the first).
        const pin = routeOptions?.pinnedModeId ?? undefined;
        const groundingInfo = mm.getActiveModeDocumentGroundingInfo?.(pin);
        const groundedContext = await mm
          .buildRetrievedActiveModeContextBlockHybrid(message, undefined, undefined, undefined, true, pin);
        if (groundedContext && groundedContext.trim()) {
          const tagged = groundingInfo
            ? `[Document-grounded mode: ${groundingInfo.modeName}]\n${groundedContext}`
            : groundedContext;
          context = context ? `${tagged}\n\n${context}` : tagged;
        }
      } catch (groundedErr: any) {
        console.warn('[LLMHelper.stream] Document-grounded manual retrieval failed, proceeding without:', groundedErr.message);
      }
    }
    if (shouldRunKnowledge) {
      try {
        // Feed to depth scorer only (not negotiation tracker) — mirrors non-streaming path fix.
        this.knowledgeOrchestrator.feedForDepthScoring(message);

        _stage('processQuestion START');
        const knowledgeResult: PromptAssemblyResult | null = await this.knowledgeOrchestrator.processQuestion(message);
        _stage('processQuestion DONE');
        // Issue #272: gate ALL premium-intercept side-effects (coaching, intro
        // shortcut, prompt/context injection) by active mode. The depth scorer
        // above stays unconditional so it keeps getting signal. When the gate
        // blocks, fall through entirely so the stream proceeds as a normal LLM
        // call with no premium-flavored injection.
        // Identity recall (intro/name questions) passes through regardless of mode compatibility —
        // the intro shortcut is factual recall, not persona injection, so it is always safe.
        // D1/R1: but never for a resume-forbidden answer type (a coding/sales/
        // lecture turn must not be answered with the candidate's intro).
        if (profileInjectionAllowed && knowledgeResult?.isIntroQuestion && knowledgeResult?.introResponse) {
          const { isJitFinalAnswerEnforced } = require('./intelligence/intelligenceFlags');
          // A bare social greeting ("hi") is not a factual answer — keep its
          // instant canned reply even under the full-JIT law.
          if (isJitFinalAnswerEnforced() && !knowledgeResult?.isBareGreeting) {
            // FULL-JIT LAW: do not emit the AOT-precomputed intro/identity as the
            // final answer. Demote it to EVIDENCE (a candidate_identity_fact
            // block) and fall through so the provider writes the answer just-in-
            // time. The precompute still saves the retrieval round-trip; only the
            // verbatim emit is removed.
            const identityFactBlock = `<candidate_identity_fact source="aot_precomputed_intro" trust="high">\n${knowledgeResult.introResponse}\n</candidate_identity_fact>\n<identity_fact_use_rule>The candidate_identity_fact above is grounded recall about the user. Use it to write a natural, first-person answer to the exact question — do not quote it verbatim, do not add facts not present in it.</identity_fact_use_rule>`;
            context = context ? `${identityFactBlock}\n\n${context}` : identityFactBlock;
            console.log('[LLMHelper] Knowledge mode (stream): AOT intro demoted to evidence (full-JIT); provider will generate');
          } else {
            console.log('[LLMHelper] Knowledge mode (stream): returning generated intro response (mode-gate bypassed for identity recall)');
            yield knowledgeResult.introResponse;
            return;
          }
        }

        // Factual recall (the user's own name/projects/skills/experience/
        // education) bypasses the premium-intercept mode gate — same rationale
        // as the intro-response bypass above and the non-streaming path. Without
        // this, candidate context is silently dropped in technical-interview/
        // team-meet/lecture modes and the base assistant answers in third person.
        const knowledgeInterceptAllowedStream = knowledgeResult
          && profileInjectionAllowed
          && (this.isPremiumKnowledgeInterceptAllowed() || knowledgeResult.factualRecall === true);
        if (knowledgeResult && knowledgeInterceptAllowedStream) {
          // Live negotiation coaching short-circuit — bypass second LLM call.
          // Coaching payload travels on the dedicated handler channel, NOT
          // through the token stream.
          if (knowledgeResult.liveNegotiationResponse) {
            this.negotiationCoachingHandler?.(knowledgeResult.liveNegotiationResponse);
            return;
          }
          // Inject knowledge system prompt — prepend CORE_IDENTITY so the
          // <security>/creator/universal-behavior rules survive. The persona
          // block carries the voice instruction and stays dominant due to
          // recency. Without this prepend, the persona REPLACES the whole
          // system prompt and the model loses all prompt-leak defenses.
          if (knowledgeResult.systemPromptInjection) {
            // Prepend CORE_IDENTITY + EXECUTION_CONTRACT so the
            // <security>/creator/universal-behavior rules AND the global
            // NUMBERS DISCIPLINE / anti-fabrication rules survive the override
            // of HARD_SYSTEM_PROMPT; the persona injection stays dominant by
            // recency. Identical to the non-streaming override site above.
            // The turn's diagram contract is carried across the replacement
            // (see carriedDiagramContract), on its own line: the assignment
            // below is matched literally by a source test.
            const carriedContract = carriedDiagramContract(systemPromptOverride);
            systemPromptOverride = `${CORE_IDENTITY}\n${EXECUTION_CONTRACT}\n\n${knowledgeResult.systemPromptInjection}`;
            if (carriedContract) systemPromptOverride += carriedContract;
          }
          // Inject knowledge context
          if (knowledgeResult.contextBlock) {
            context = context
              ? `${knowledgeResult.contextBlock}\n\n${context}`
              : knowledgeResult.contextBlock;
          }
        }
        // Diagnostic-only (2026-07-26, live-testing session, Bug #3
        // follow-up): the "not directly mentioned" symptom on JD-fact
        // questions was traced up to this exact point without a live
        // process to confirm whether `context` actually carries real JD/
        // resume content by here — every earlier gate checked out empirically
        // (planAnswer's gate, isProfileGroundingV2Enabled, buildGroundingBlock)
        // but the remaining discrepancy could not be resolved without this
        // signal. Cheap, observe-only, never affects behavior.
        const { isIntelligenceFlagEnabled: _isTraceFlagOn } = require('./intelligence/intelligenceFlags');
        if (_isTraceFlagOn('trace')) {
          try {
            console.log('[LLMHelper.stream] knowledge-intercept diagnostic', {
              knowledgeResultPresent: Boolean(knowledgeResult),
              factualRecall: knowledgeResult?.factualRecall === true,
              knowledgeInterceptAllowedStream,
              hasContextBlock: Boolean(knowledgeResult?.contextBlock),
              contextBlockChars: knowledgeResult?.contextBlock?.length ?? 0,
              contextHasTargetJob: Boolean(context && context.includes('<target_job>')),
              contextChars: context?.length ?? 0,
            });
          } catch { /* diagnostics only */ }
        }
      } catch (knowledgeError: any) {
        console.warn('[LLMHelper] Knowledge mode (stream) processing failed, falling back:', knowledgeError.message);
      }
    }

    // ============================================================
    // ACTIVE MODE INJECTION (Context + System Prompt Suffix)
    // Skipped for UNIVERSAL_* callers — those prompts have their own
    // CORE_IDENTITY/EXECUTION_CONTRACT and context-handling rules; appending
    // mode prompt + 40KB ref-block on top duplicates the contract and pushes
    // the latest interviewer turn out of recency. User-created custom modes are
    // the exception: their prompt/files ARE the user's selected behavior and must
    // remain authoritative on the manual CHAT_MODE_PROMPT path.
    //
    // RC1 FIX (round 2): use the flag captured at function entry
    // (`callerOriginallyPassedUniversalOverride`), NOT a fresh re-derivation
    // from `systemPromptOverride` here — by this point the knowledge-intercept
    // block above may have REASSIGNED `systemPromptOverride` to the profile
    // grounding's own system prompt (whenever `knowledgeResult.
    // systemPromptInjection` was truthy), which broke the `=== CHAT_MODE_PROMPT`
    // identity check every time and silently let the active mode's full
    // template (e.g. 42.8k-char MODE_LOOKING_FOR_WORK_PROMPT, containing the
    // live-WTA-only "Nothing actionable right now." escape hatch) leak onto
    // manual-chat profile answers. See the entry-point comment for the full
    // root-cause trace.
    const isUniversalOverride = callerOriginallyPassedUniversalOverride;
    let modesMgrForInjection: {
      getActiveModeDocumentGroundingInfo?: (pinnedModeId?: string) => ActiveModeDocumentGroundingInfo;
      getActiveModeSystemPromptSuffix: (pinnedModeId?: string) => string;
      getModeSnapshot?: (modeId: string) => unknown;
      buildRetrievedActiveModeContextBlock: (...args: any[]) => string;
      buildRetrievedActiveModeContextBlockHybrid?: (...args: any[]) => Promise<string>;
      getActiveModePinnedInstructions?: (...args: any[]) => string;
      getReferenceFiles?: (modeId: string) => unknown[];
    } | null = null;
    let activeModeGroundingInfo: ActiveModeDocumentGroundingInfo | null = null;
    try {
      // Typed require — see the note at the sibling injection site above.
      const { ModesManager } = require('./services/ModesManager') as typeof import('./services/ModesManager');
      modesMgrForInjection = ModesManager.getInstance();
      // Grounding-campaign3 (2026-07-23): thread the t0 mode pin through every
      // active-mode read below so the always-on injection cannot borrow a
      // mid-request switch. When no pin is supplied the methods fall back to
      // their existing live-singleton semantics (the pin field is optional).
      const _pinnedModeId = routeOptions?.pinnedModeId ?? undefined;
      activeModeGroundingInfo = modesMgrForInjection.getActiveModeDocumentGroundingInfo?.(_pinnedModeId) ?? null;
    } catch { /* non-fatal: preserve legacy skip behavior if modes cannot load */ }
    const isActiveCustomMode = activeModeGroundingInfo?.isCustom === true;
    // `!v3OwnedTurn`: a V3-owned turn must not enter ANY of the doc-grounded
    // machinery this local gates (system-prompt reshape at ~5030, the govern
    // block, the userContent wrapping at ~5260) — see the v3OwnedTurn comment
    // above. Legacy callers are unaffected (v3OwnedTurn is false without the
    // route option).
    // Defect C (2026-08-01): STRICT shaping (system-prompt reshape, question-
    // first doc wrapping, scope-denied refusal) now keys on the EXPLICIT
    // strictness flag. The template seed marks every non-interview mode
    // `reference_files_primary`, so the broad flag classified a stock Team
    // Meet/Lecture — zero files, zero custom prompt — as a strict document-
    // grounded custom mode and suppressed its general-knowledge fallback.
    // Reference-file INJECTION above (:documentGroundedCustomModeActive) is
    // unchanged: surfacing attached documents is correct for default modes;
    // refusing to answer beyond them is not.
    // FILES-AWARE, matching the two sibling gates. R6 (577d2329) made
    // `generateSuggestion` and `chatWithGemini` files-aware and R2 did the same
    // for WhatToAnswerLLM — this third copy was simply not on that list, so the
    // streaming path kept enforcing strict-only while both of its siblings had
    // moved on. R1 of that same campaign names the resulting shape exactly:
    // "strict-only had dropped doc enforcement for seeded modes users uploaded
    // real files into, while manual chat kept it (new asymmetry, inverse
    // polarity)". The same answer therefore arrived doc-grounded or not
    // depending on which entry point served it.
    //
    // The concern in the comment above is UNCHANGED by this, and is in fact what
    // the extra term exists for: a stock Team Meet/Lecture with zero files and
    // zero custom prompt fails `hasReferenceFiles`, so it is still not treated
    // as document-grounded and still keeps its general-knowledge fallback. Only
    // a seeded mode the user actually uploaded documents into now enforces —
    // which is the behaviour the 2026-08-11 denial reports asked for.
    //
    // `!v3OwnedTurn` is preserved: when V3 owns the turn it has already resolved
    // evidence, and a second retrieval here would override it.
    const forceDocumentGrounding = !v3OwnedTurn && (
      activeModeGroundingInfo?.strictDocumentGroundedActive === true
      || (activeModeGroundingInfo?.documentGroundedCustomModeActive === true
        && activeModeGroundingInfo?.hasReferenceFiles === true)
    );
    // Hoisted to function scope (round-6) so the document-grounded userContent
    // shaping below can read the actual retrieval output as `retrievedBlock`.
    // It is assigned inside the mode-injection block; '' when retrieval didn't
    // fire, in which case the shaping falls back to the standard CONTEXT: shape.
    let modeContextBlock = '';
    // Hoisted alongside modeContextBlock (OKF Phase 3) so the telemetry block
    // after the mode-injection try/catch can report which retrieval path won.
    let usedRerankPath = false;
    // MODE-SCOPED answer types (manual regression 2026-06-12): a manual sales/
    // lecture turn NEEDS the active mode's voice + retrieved product material —
    // CHAT_MODE_PROMPT's blanket "universal override" skip left sales-mode
    // pricing questions answered as "I'm Natively, an AI assistant. I don't have
    // a product." For these types the mode suffix/context is the answer's whole
    // grounding, so the skip is bypassed (the route still scopes sensitivity).
    const isModeScopedAnswer = routeOptions?.answerType === 'sales_answer'
      || routeOptions?.answerType === 'product_candidate_mix_answer'
      || routeOptions?.answerType === 'lecture_answer'
      || routeOptions?.answerType === 'definitional_answer'
      || routeOptions?.answerType === 'list_answer'
      || routeOptions?.answerType === 'exact_numeric_answer'
      || routeOptions?.answerType === 'document_structure_answer'
      || routeOptions?.answerType === 'document_absent_fact_refusal'
      || routeOptions?.answerType === 'document_followup_answer';
    const shouldSkipModeInjection = skipModeInjection || (isUniversalOverride && !isModeScopedAnswer && !isActiveCustomMode);
    // Temporary H4 forensic trace: E2E-only, opt-in, and removed after this
    // one-question stage capture. It separates resolver latency from final prompt
    // rendering and provider dispatch without logging reference content.
    const h4StageTrace = process.env.NATIVELY_E2E === '1'
      && process.env.NATIVELY_H4_STAGE_TRACE === '1';
    const markH4Stage = (stage: string, details: Record<string, unknown> = {}) => {
      if (h4StageTrace) console.log('[TRACE:H4-STAGE]', JSON.stringify({ stage, atMs: Date.now() - _t0, ...details }));
    };

    if (!shouldSkipModeInjection) {
      try {
        const modesMgr = modesMgrForInjection || require('./services/ModesManager').ModesManager.getInstance();
        const modePromptSuffix = modesMgr.getActiveModeSystemPromptSuffix(routeOptions?.pinnedModeId ?? undefined);
        // D1/R1: scope the mode's customContext by the REAL answer type when the
        // caller supplied one (modeAnswerType), so sensitive chunks (salary/
        // pricing) are correctly gated — included ONLY for a negotiation answer,
        // excluded everywhere else. Falls back to 'general_meeting_answer' (the
        // prior hardcoded value) when no route was passed, so legacy callers are
        // unchanged. Previously this was ALWAYS hardcoded, which both blocked
        // sensitive context from legitimate negotiation turns AND mis-scoped
        // every other answer type.
        // PI v3 (W2): customContext is PINNED below (always-on), so retrieval is
        // scoped to reference files only — the same text never ships twice.
        //
        // Phase 1 (smart-retrieval): the manual chat path has LOOSER latency
        // than a live transcript turn, so when `ragLocalRerank` is on it opts
        // into the async hybrid retriever WITH the cross-encoder rerank
        // escalation (allowRerank=true). Default (flag off) → the existing sync
        // lexical retriever, byte-for-byte unchanged. The hybrid call is guarded
        // so any failure falls back to the sync path the manual flow always used.
        // modeContextBlock / usedRerankPath hoisted to function scope above (round-6 / OKF Phase 3).
        //
        // ── EVIDENCE-EXECUTION-REPAIR (2026-07-11): single canonical retrieval ──
        // When this turn is Context-OS-governed (routeOptions.contextOsGeneration
        // present + contextOsEvidencePackEnabled), retrieval runs EXACTLY ONCE
        // through EvidenceResolver — never the legacy hybrid-string-then-
        // re-derive-a-pack round trip. The resulting EvidencePack is written to
        // `_cog.evidencePack` IMMEDIATELY (before the provider request), so it
        // is the SAME object identity the post-stream validator (Phase 10) and
        // claim persistence consume — no second retrieval, ever, for a
        // Context-OS-governed turn. See docs/context-os/evidence-execution-repair/
        // 01_EXECUTION_TIMELINE.md for the defect this replaces and
        // 04_EVIDENCE_RESOLVER.md for the design.
        let resolvedViaEvidenceResolver = false;
        let governedEvidenceResolutionStarted = false;
        let governedTurnQuestion: string | null = null;
        markH4Stage('mode_injection_enter', {
          forceDocumentGrounding,
          hasContextOsGeneration: Boolean(routeOptions?.contextOsGeneration),
        });
        try {
          const _cogEarly = routeOptions?.contextOsGeneration as import('./intelligence/context-os').ContextOsGenerationContext | undefined;
          const { isIntelligenceFlagEnabled: _isFlagOn } = require('./intelligence/intelligenceFlags');
          if (_cogEarly && _cogEarly.govern && forceDocumentGrounding && _isFlagOn('contextOsEvidencePackEnabled')) {
            governedEvidenceResolutionStarted = true;
            // The user's message is the turn question when the governance
            // context carries none (2026-09-07): this used to throw, and the
            // throw surfaced as "could you rephrase the question?".
            governedTurnQuestion = _cogEarly.turnQuestion?.trim() || String(message || '').trim() || null;
            markH4Stage('resolver_enter', { hasTurnQuestion: Boolean(governedTurnQuestion) });
            if (!governedTurnQuestion) throw new Error('governed turn missing immutable turn question');
            if (_cogEarly.evidencePack) {
              modeContextBlock = _cogEarly.evidencePack.items
                .map((it: any) => `[Section: ${it.pointer?.section || it.sourceId}]\n${it.text}`)
                .join('\n\n');
              usedRerankPath = true;
              resolvedViaEvidenceResolver = true;
            } else {
            const { EvidenceResolver } = require('./intelligence/context-os/EvidenceResolver') as typeof import('./intelligence/context-os/EvidenceResolver');
            const { classifyQuestion } = require('./services/knowledge/QuestionClassifier');
            const { queryOkfCards } = require('./services/knowledge/OkfRetriever');
            const { KnowledgeManager } = require('./services/knowledge/KnowledgeManager');
            // Grounding-campaign3 (2026-07-23): resolve the t0-pinned mode row.
            // Live singleton read here was the third always-on unpinned read the
            // security audit flagged; without this pin the entire Context-OS-
            // governed path could leak a different mode's evidence after a mid-
            // request mode switch. modeSnapshots are returned frozen by
            // getModeSnapshot(); .getActiveMode() returns the live row, both
            // supply the same row shape the EvidenceResolver expects.
            const _pinnedModeIdEvidenceResolver = routeOptions?.pinnedModeId ?? null;
            const activeModeRow = _pinnedModeIdEvidenceResolver
              ? (modesMgr.getModeSnapshot?.(_pinnedModeIdEvidenceResolver) ?? modesMgr.getActiveMode?.())
              : modesMgr.getActiveMode?.();
            if (activeModeRow) {
              const resolver = new EvidenceResolver({
                getModeSnapshot: () => activeModeRow,
                getReferenceFiles: (modeId: string) => modesMgr.getReferenceFiles(modeId),
                // Evidence-execution-repair (2026-07-12): MUST go through
                // modesMgr's own retrieveHybridRaw, not a freshly-constructed
                // ModeContextRetriever — a fresh instance has no shared
                // embedding pipeline wired (that only happens once, at
                // RAGManager init, on ModesManager's own singleton instance),
                // so every retrieveHybrid() call on it silently returns zero
                // chunks and EvidenceResolver reports 'insufficient' evidence
                // even when the mode's files are genuinely indexed and ready.
                // This was a real regression discovered during Phase 12 live
                // benchmarking: retrieval worked when called through
                // ModesManager (inspect-retrieval, buildRetrievedActive...Hybrid)
                // but silently returned empty when EvidenceResolver called its
                // own orphaned instance.
                hybridRetriever: { retrieveHybrid: (m: any, files: any, opts: any) => modesMgr.retrieveHybridRaw(m, files, opts) },
                knowledgeManager: { getPackForFile: (fileId: string) => KnowledgeManager.getInstance().getPackForFile(fileId) },
                classifyQuestion,
                queryOkfCards,
              });
              const resolution = await resolver.resolve({
                turnId: _cogEarly.contract.turnId,
                question: governedTurnQuestion,
                sourceContract: _cogEarly.contract,
                activeMode: { modeId: activeModeRow.id, modeUniqueId: activeModeRow.id },
                requestedProperty: _cogEarly.contract.requestedProperty,
                transcript: context,
                followUpReferentHint: routeOptions?.followUpReferentHint,
              });
              (_cogEarly as any).evidencePack = resolution.pack;
              (_cogEarly as any).resolutionStrategy = resolution.strategy;
              markH4Stage('resolver_exit', {
                strategy: resolution.strategy,
                itemCount: resolution.pack.items.length,
                answerPolicy: resolution.pack.answerPolicy,
              });
              // Render the SAME pack into the legacy string shape so downstream
              // telemetry/budget-check code (unchanged below) keeps working —
              // this is the ONLY place the pack is turned into text, and it is
              // rendered from the resolver's result, never re-retrieved.
              modeContextBlock = resolution.pack.items
                .map((it: any) => `[Section: ${it.pointer?.section || it.sourceId}]\n${it.text}`)
                .join('\n\n');
              usedRerankPath = true;
              resolvedViaEvidenceResolver = true;
              if (_isFlagOn('trace')) {
                console.log('[EVIDENCE-RESOLVER]', JSON.stringify({
                  turnId: _cogEarly.contract.turnId,
                  strategy: resolution.strategy,
                  packId: resolution.pack.packId,
                  itemCount: resolution.pack.items.length,
                  confidence: resolution.confidence,
                  answerPolicy: resolution.pack.answerPolicy,
                }));
              }
            }
            }
          }
        } catch (_evidenceResolverErr: any) {
          markH4Stage('resolver_error', { message: _evidenceResolverErr?.message || String(_evidenceResolverErr) });
          const _cogEarly = routeOptions?.contextOsGeneration as import('./intelligence/context-os').ContextOsGenerationContext | undefined;
          if (governedEvidenceResolutionStarted && _cogEarly) {
            const { emptyEvidencePack } = require('./intelligence/context-os/evidencePack') as typeof import('./intelligence/context-os/evidencePack');
            _cogEarly.evidencePack = emptyEvidencePack({
              turnId: _cogEarly.contract.turnId,
              sourceOwner: _cogEarly.contract.sourceOwner,
              requestedProperty: _cogEarly.contract.requestedProperty,
              answerPolicy: _cogEarly.contract.sourceOwner === 'clarify' ? 'ask_clarification' : 'refuse_insufficient_evidence',
            });
            resolvedViaEvidenceResolver = true;
          }
          console.warn('[LLMHelper] EvidenceResolver governed retrieval failed; governed turn will not use legacy retrieval:', _evidenceResolverErr?.message);
        }
        try {
          // Evidence-execution-repair: when EvidenceResolver already resolved
          // this turn's evidence above, skip the entire legacy hybrid/lexical
          // retrieval block — modeContextBlock + usedRerankPath are already set.
          if (resolvedViaEvidenceResolver) { /* no-op: fall through to pinned instructions below */ } else {
          // Document-grounded custom mode (audit 2026-06-27, real-path fix):
          // previously the `!forceDocumentGrounding` term SKIPPED the hybrid
          // (semantic + cross-encoder) retriever for document-grounded modes,
          // forcing the sync lexical path. Now document-grounded modes ALSO
          // use the hybrid path. To avoid a cold/slow embedder stalling the
          // hot path past the first-useful deadline (which would abort to the
          // canned fallback), the hybrid call is raced against a budget; on
          // timeout we fall through to the sync lexical retriever — same
          // fallback the manual flow always had.
          //
          // Phase 2 (semantic-retrieval repair, 2026-08-13): eligibility,
          // argument mapping, and the race live in modeHybridEligibility —
          // SHARED with chatWithGemini so the two entry points can no longer
          // drift (this site's semantics were adopted as canonical). This is
          // the streaming site, so it passes the race budget; see the module
          // doc for the documented budget asymmetry.
          // eslint-disable-next-line @typescript-eslint/no-var-requires
          const { shouldUseHybridRetrieval, runHybridModeRetrieval, hybridRetrievalBudgetMs } = require('./llm/modeHybridEligibility');
          if (shouldUseHybridRetrieval({ forceDocumentGrounding })) {
            const budgetMs = hybridRetrievalBudgetMs(forceDocumentGrounding);
            const { block, timedOut } = await runHybridModeRetrieval(modesMgr, {
              query: message,
              context,
              answerType: modeAnswerType(routeOptions),
              forceDocumentGrounding,
              pinnedModeId: routeOptions?.pinnedModeId ?? undefined,
              followUpReferentHint: routeOptions?.followUpReferentHint,
              budgetMs,
            });
            if (!timedOut && block != null) {
              modeContextBlock = block;
              usedRerankPath = true;
            } else if (timedOut) {
              console.warn(`[LLMHelper] manual hybrid retrieval exceeded ${budgetMs}ms — using sync lexical fallback`, { forceDocumentGrounding });
              telemetryService.track({ name: 'doc_grounded_hybrid_timeout', properties: { budgetMs, forceDocumentGrounding } });
            }
          }
          }
        } catch (_rerankErr: any) {
          console.warn('[LLMHelper] manual hybrid+rerank path failed, using sync lexical:', _rerankErr?.message);
        }
        if (!usedRerankPath && !governedEvidenceResolutionStarted) {
          // Pass undefined for tokenBudget when doc-grounded — the retriever
          // auto-upgrades to DOC_GROUNDED_TOKEN_BUDGET (3600) internally.
          modeContextBlock = modesMgr.buildRetrievedActiveModeContextBlock(message, context, forceDocumentGrounding ? undefined : 1800, modeAnswerType(routeOptions), true, routeOptions?.pinnedModeId ?? undefined, { forceDocumentGrounding, followUpReferentHint: routeOptions?.followUpReferentHint });
        }
        // Root-cause fix (2026-07-23): surface the block this generation call
        // actually used back to the caller, regardless of governance state
        // (typed pack, legacy hybrid, or sync lexical) — see
        // ContextOsGenerationContext.retrievedBlockRaw. Consolidates retrieval
        // to a single call per turn: a post-stream validator (e.g.
        // ipcHandlers.ts's doc-grounded gate) can reuse this instead of
        // independently re-retrieving with different query/budget params.
        if (modeContextBlock) {
          const _cogRetrieved = routeOptions?.contextOsGeneration as import('./intelligence/context-os').ContextOsGenerationContext | undefined;
          if (_cogRetrieved) (_cogRetrieved as any).retrievedBlockRaw = modeContextBlock;
        }
        // The mode's user-authored "Real-time prompt", deterministic — applies on
        // every answer instead of only when retrieval happened to score it.
        // Sensitivity-scoped by answer type inside the accessor.
        const pinnedInstructions: string = modesMgr.getActiveModePinnedInstructions?.(modeAnswerType(routeOptions), routeOptions?.pinnedModeId ?? undefined) || '';

        // Prompt System v2: a v2-composed base already carries the active
        // mode's contract — appending the legacy MODE_* template on top would
        // duplicate the role and reintroduce the exact formatting rules v2
        // replaces (mandatory bold, dash bullets, canned admissions). Pinned
        // custom instructions below still apply — they are user config, not a
        // competing mode template.
        //
        // callerPromptCarriesV2Core covers the v2 prompt with a rule appended.
        // Recap is one: its source contract made the exact-match check miss,
        // and the template landed AFTER the recap action with "the most recent
        // turn contains a question: generate what the user should say". On
        // claude-haiku-5-5 Recap then answered the question again 6 times in
        // 8; without the template, 0 in 8 (2026-10-09).
        if (modePromptSuffix && !callerPassedV2Prompt && !callerPromptCarriesV2Core) {
          const baseForMode = systemPromptOverride || HARD_SYSTEM_PROMPT;
          systemPromptOverride = `${baseForMode}\n\n## ACTIVE MODE\n${modePromptSuffix}`;
        }
        if (pinnedInstructions) {
          const baseForPin = systemPromptOverride || HARD_SYSTEM_PROMPT;
          // ONE renderer for every carrier (2026-09-20): the copy that lived here told
          // the model, for every BUILT-IN mode, that the user's prompt was "never
          // overriding the rules above" — i.e. subordinate to the very defaults it
          // was written to change. See renderUserInstructionSystemLayer.
          const pinnedLayer = renderUserInstructionSystemLayer(pinnedInstructions, { isCustomMode: isActiveCustomMode });
          if (pinnedLayer) systemPromptOverride = `${baseForPin}\n\n${pinnedLayer}`;
        }

        if (isActiveCustomMode) {
          console.log('[LLMHelper] Active custom mode injection', {
            selectedModeType: 'custom',
            customModeId: activeModeGroundingInfo?.modeId,
            hasCustomPrompt: activeModeGroundingInfo?.hasCustomPrompt === true,
            hasReferenceFiles: activeModeGroundingInfo?.hasReferenceFiles === true,
            documentGrounded: activeModeGroundingInfo?.documentGrounded === true,
            documentGroundedCustomModeActive: activeModeGroundingInfo?.documentGroundedCustomModeActive === true,
            answerType: routeOptions?.answerType,
            modeLock: true,
            modeLockReason: 'user_created_custom_mode',
          });
        }

        if (modeContextBlock) {
          const existingLen = context?.length ?? 0;
          const COMBINED_CTX_CAP = 60_000;
          if (existingLen + modeContextBlock.length > COMBINED_CTX_CAP) {
            const available = Math.max(0, COMBINED_CTX_CAP - existingLen);
            const trimmed = available > 0 ? modeContextBlock.slice(0, available) + '\n[...mode context truncated]' : '';
            console.warn(`[LLMHelper] Combined context exceeded ${COMBINED_CTX_CAP} chars — mode context trimmed`);
            if (trimmed) context = context ? `${trimmed}\n\n${context}` : trimmed;
          } else {
            context = context ? `${modeContextBlock}\n\n${context}` : modeContextBlock;
          }
        }
      } catch (_modeErr: any) {
        console.warn('[LLMHelper] ModesManager injection failed (non-fatal):', _modeErr?.message);
      }
    } else {
      // THE USER'S INSTRUCTIONS ARE NOT "MODE CONTEXT" (2026-09-20).
      //
      // `shouldSkipModeInjection` exists so a coding / safety / universal-prompt
      // turn does not pull the active mode's résumé, JD, reference files or
      // 23–45k legacy template. But the block it skips was ALSO the only place
      // typed chat delivered the mode's Real-time prompt — so, found by driving
      // this method for real (real ModesManager, real DB, provider spied):
      //   · with the v2 prompt active (the default) NO built-in mode — General,
      //     Seminar, Call Centre, Sales — ever received the user's instructions
      //     in typed chat, and
      //   · no typed-chat CODING turn did in any mode ("Java only" included).
      // The instruction layer is answer-type scoped by the accessor (facts and
      // sensitive chunks never pass on coding turns), so it is safe exactly
      // where the rest of the mode context is not.
      //
      // Guards: never twice (the live path and V3-owned typed turns already
      // carry the block in the prompt they hand us); never on a safety
      // redirect; and only for an ANSWER turn — internal utility calls (recap,
      // follow-up questions, summaries) pass no answerType and must not be bent
      // to "Answer in 100 words".
      try {
        const alreadyCarried = /<user_instructions\b|<custom_instructions>/.test(`${systemPromptOverride || ''}\n${message || ''}`);
        const answerTurn = Boolean(routeOptions?.answerType);
        if (!alreadyCarried && answerTurn) {
          const modesMgr = modesMgrForInjection || require('./services/ModesManager').ModesManager.getInstance();
          const pinnedInstructions: string = modesMgr.getActiveModePinnedInstructions?.(modeAnswerType(routeOptions), routeOptions?.pinnedModeId ?? undefined) || '';
          const pinnedLayer = renderUserInstructionSystemLayer(pinnedInstructions, { isCustomMode: isActiveCustomMode });
          if (pinnedLayer) systemPromptOverride = `${systemPromptOverride || HARD_SYSTEM_PROMPT}\n\n${pinnedLayer}`;
        }
      } catch (_pinErr: any) {
        console.warn('[LLMHelper] user-instruction layer failed (non-fatal):', _pinErr?.message);
      }
    }

    // Preparation
    let isMultimodal = !!(imagePaths?.length);
    // `context` here is the legacy transcript/context blob — state that
    // LITERALLY, the way chatWithGemini already does, instead of leaving it to
    // the payload heuristic. Everything else the caller declares
    // (extraDataScopes) or the payload's own markup discloses.
    const contextScopes = [
      ...extraDataScopes,
      ...(context?.trim() ? ['transcript' as ProviderDataScope] : []),
      ...this.inferContextScopes(context),
      ...this.inferEmbeddedMessageScopes(message),
    ];
    const deniedOutboundScopes = this.getDeniedOutboundScopes(message, imagePaths, contextScopes);
    if (deniedOutboundScopes.length > 0) {
      const ollamaAvailable = this.useOllama && await this.ensureOllamaModelSelected(deniedOutboundScopes.includes('screenshots') || Boolean(imagePaths?.length));
      for (const scope of deniedOutboundScopes) {
        this.logScopeFallback(scope, ollamaAvailable ? 'routing' : 'omitting');
      }
      if (deniedOutboundScopes.includes('reference_files') && forceDocumentGrounding && !ollamaAvailable) {
        yield DOCUMENT_GROUNDING_SCOPE_DENIED_MESSAGE;
        return;
      }
      if (ollamaAvailable) {
        const ollamaScopePrompt = this.resolveLocalSystemPrompt(this.injectLanguageInstruction(systemPromptOverride || HARD_SYSTEM_PROMPT));
        yield* this.streamWithOllama(message, context, ollamaScopePrompt, imagePaths, abortSignal, this.localVisionOverride(imagePaths));
        return;
      }
      if (deniedOutboundScopes.includes('transcript')) context = undefined;
      if (deniedOutboundScopes.includes('reference_files')) context = undefined;
      if (deniedOutboundScopes.includes('profile_history')) context = undefined;
      if (deniedOutboundScopes.includes('post_call_summary')) context = undefined;
      message = this.stripDeniedScopedBlocksFromMessage(message, deniedOutboundScopes);
      if (deniedOutboundScopes.includes('screenshots')) imagePaths = undefined;
      isMultimodal = !!(imagePaths?.length);
    }

    // ── Screen-understanding mode ───────────────────────────────────────────
    // "Keep screenshots on this device" (private_vision) and "Require a
    // vision-capable provider" (vision_only) reached exactly ONE runtime call
    // site — generate-what-to-say — while this, the primary
    // Ask-AI-with-screenshot path, forwarded imagePaths to the cloud cascade
    // untouched. Decided here, WITH the screenshots scope, so the two switches
    // over the same bytes cannot disagree. The last-boundary check in
    // assertOutboundScopes makes it true by construction; this block exists so
    // the user gets one clear sentence instead of a cascade of provider errors.
    {
      const { decision: visionDecision, localAvailable: localVisionAvailable, localTarget: localVisionTarget } =
        await this.resolveOutboundVisionDecision(imagePaths, !deniedOutboundScopes.includes('screenshots'));
      if (visionDecision.action === 'block') {
        console.warn(`[VisionPolicy] blocked: ${visionDecision.reason}`);
        yield visionDecision.message ?? PRIVATE_VISION_NO_LOCAL_MESSAGE;
        return;
      }
      if (visionDecision.action === 'local_only') {
        if (localVisionTarget === 'custom') {
          // The selected local endpoint answers, and ONLY it: this is not the
          // vision chain, so a failure is shown as a failure and nothing falls
          // through to a cloud rung. streamWithCustom runs its own last-boundary
          // check (assertOutboundImagesAllowed), which admits a local host.
          console.warn(`[VisionPolicy] routing screenshot to the selected local endpoint: ${visionDecision.reason}`);
          const endpointPrompt = this.injectLanguageInstruction(systemPromptOverride || HARD_SYSTEM_PROMPT);
          let emitted = false;
          try {
            for await (const piece of this.streamWithCustom(message, context, imagePaths, endpointPrompt, abortSignal)) {
              emitted = true;
              yield piece;
            }
          } catch (e: any) {
            if (abortSignal?.aborted) return;
            const refusal = this.describePrivacyRefusal(e);
            if (refusal) { yield refusal; return; }
            if (emitted) {
              console.warn(`[LLMHelper] Local endpoint failed AFTER first token — ending stream: ${e?.message || e}`);
              yield LLMHelper.TRUNCATION_SENTINEL;
              return;
            }
            yield typeof e?.status === 'number'
              ? `Error: Custom Provider returned HTTP ${e.status}`
              : `Error: the local custom provider could not answer (${String(e?.message || 'unknown error').slice(0, 120)}).`;
          }
          return;
        }
        if (localVisionAvailable) {
          console.warn(`[VisionPolicy] routing screenshot to local vision: ${visionDecision.reason}`);
          const localVisionPrompt = this.resolveLocalSystemPrompt(this.injectLanguageInstruction(systemPromptOverride || HARD_SYSTEM_PROMPT));
          yield* this.streamWithOllama(message, context, localVisionPrompt, imagePaths, abortSignal, this.localVisionOverride(imagePaths));
          return;
        }
        if (visionDecision.whenLocalUnavailable === 'block') {
          console.warn(`[VisionPolicy] blocked (no local vision): ${visionDecision.reason}`);
          yield visionDecision.message ?? PRIVATE_VISION_NO_LOCAL_MESSAGE;
          return;
        }
        // drop_images: no local model and the scope forbids the cloud. The
        // image is discarded, never sent — the Privacy panel's "Omitted" badge
        // describes exactly this.
        console.warn(`[VisionPolicy] dropping screenshot (no local vision): ${visionDecision.reason}`);
        imagePaths = undefined;
        isMultimodal = false;
      }
    }

    // Determine the system prompt to use
    // logic: if override provided, use it. otherwise use HARD_SYSTEM_PROMPT (which is the universal base)
    let baseSystemPrompt = systemPromptOverride || HARD_SYSTEM_PROMPT;
    // Document-grounded custom mode (audit 2026-06-28, weak-model real-path
    // fix): append the greeting-suppression + answer-directly override at the
    // SOURCE. This runs INSIDE streamChat so it applies on EVERY entry point
    // (gemini-chat-stream, phone chat, and the E2E harness) — not just the IPC
    // handler. The weak production model (gemini-3.1-flash-lite) otherwise
    // collapses to the CHAT_MODE_PROMPT greeting for real document questions.
    if (forceDocumentGrounding) {
      const { shapeDocumentGroundedSystemPrompt } = require('./llm/documentGroundedPrompt');
      baseSystemPrompt = shapeDocumentGroundedSystemPrompt(baseSystemPrompt, true);
    }
    const finalSystemPrompt = this.injectLanguageInstruction(baseSystemPrompt);
    let combinedContext = context;

    // Helper to build combined user message
    // Document-grounded custom mode (audit 2026-06-28, weak-model real-path
    // fix): put the QUESTION FIRST (and restate it LAST) around the retrieved
    // material. The default "CONTEXT:\n…\n\nUSER QUESTION:\n…" shape buried the
    // question after ~9-12K chars of context + identity block, so the weak
    // model lost the ask and answered from whatever fact dominated the context.
    //
    // CRITICAL: retrievedBlock MUST be the actual retrieval output
    // (modeContextBlock), NOT combinedContext. combinedContext also contains
    // the candidate contract, Hindsight recall, skill instructions, and
    // rolling transcript — all of which would be mislabeled as uploaded
    // reference material under the "## UPLOADED REFERENCE MATERIAL" header,
    // causing the model to treat unrelated context as authoritative facts.
    // modeContextBlock is empty when retrieval didn't fire; in that case we
    // fall back to the standard CONTEXT: shape so we don't lose all signal.
    // OKF Phase 3 (2026-07-01): when okfHybridRetrieval is on and the active
    // mode is document-grounded, query OKF Knowledge Cards (generated in
    // Phase 2) for this question and prepend them to the retrievedBlock —
    // cards first (curated synthesis), raw chunks second (verbatim,
    // win-on-conflict per OkfPromptFormatter). Falls through to the
    // chunk-only block untouched on any failure or when no pack exists yet.
    let evidenceBlockForPrompt = modeContextBlock;
    let okfCardCountForTelemetry = 0;
    if (forceDocumentGrounding) {
      try {
        const { isOkfHybridRetrievalEnabled } = require('./intelligence/intelligenceFlags');
        if (isOkfHybridRetrievalEnabled()) {
          const modesMgr = modesMgrForInjection || require('./services/ModesManager').ModesManager.getInstance();
          // Grounding-campaign3 (2026-07-23): honor the t0 pin. OKF card
          // retrieval here is one of the three "always-on" unpinned reads the
          // security audit flagged; without this guard a mid-request mode
          // switch feeds the second mode's OKF cards into an answer scoped to
          // the first. When no pin is supplied we deliberately fall through
          // to the live singleton (legacy manual-chat callers don't carry
          // routeOptions.pinnedModeId and must keep their existing behavior).
          const pinnedModeId = routeOptions?.pinnedModeId ?? null;
          const activeMode = pinnedModeId
            ? modesMgr.getModeSnapshot?.(pinnedModeId) ?? null
            : modesMgr.getActiveMode?.();
          if (activeMode) {
            const { KnowledgeManager } = require('./services/knowledge/KnowledgeManager');
            const { classifyQuestion } = require('./services/knowledge/QuestionClassifier');
            const { queryOkfCards } = require('./services/knowledge/OkfRetriever');
            const { formatCardsForPrompt, buildOkfEvidenceBlock } = require('./services/knowledge/OkfPromptFormatter');
            const referenceFiles = modesMgr.getReferenceFiles?.(activeMode.id) || [];
            const classification = classifyQuestion(message);
            const km = KnowledgeManager.getInstance();
            const allScoredCards: any[] = [];
            const packsForGraphExpansion: any[] = [];
            for (const file of referenceFiles) {
              const pack = km.getPackForFile(file.id);
              if (!pack || pack.cards.length === 0) continue;
              const scored = queryOkfCards(pack, message, classification, { topN: 6, fileId: file.id });
              allScoredCards.push(...scored);
              packsForGraphExpansion.push(pack);
            }
            if (allScoredCards.length > 0) {
              allScoredCards.sort((a, b) => b.score - a.score);
              const topCards = allScoredCards.slice(0, 6);
              okfCardCountForTelemetry = topCards.length;
              const cardsBlock = formatCardsForPrompt(topCards);

              // OKF Phase 4 (default OFF): graph expansion — related-concept
              // HINTS only, never a citable fact on its own. Expands from the
              // question's target entities up to depth 2 over each pack's
              // relations. Appended AFTER the cards block so it never
              // outranks direct card/chunk evidence in the prompt.
              let graphHints = '';
              try {
                const { isOkfGraphExpansionEnabled } = require('./intelligence/intelligenceFlags');
                if (isOkfGraphExpansionEnabled() && classification.targetEntities.length > 0) {
                  const { resolveStartNodeIds, expandGraph, formatGraphHintsForPrompt } = require('./services/knowledge/GraphRetriever');
                  const allHints: any[] = [];
                  for (const pack of packsForGraphExpansion) {
                    const startIds = resolveStartNodeIds(pack, classification.targetEntities);
                    if (startIds.length === 0) continue;
                    allHints.push(...expandGraph(pack, startIds, 2));
                  }
                  graphHints = formatGraphHintsForPrompt(allHints);
                }
              } catch (_graphErr: any) {
                console.warn('[LLMHelper] OKF graph expansion skipped (non-fatal):', _graphErr?.message);
              }

              const combinedCardsBlock = graphHints ? `${cardsBlock}\n\n${graphHints}` : cardsBlock;
              evidenceBlockForPrompt = buildOkfEvidenceBlock({ cardsBlock: combinedCardsBlock, rawChunkText: modeContextBlock });
            }
          }
        }
      } catch (_okfErr: any) {
        console.warn('[LLMHelper] OKF card retrieval skipped (non-fatal):', _okfErr?.message);
      }
    }

    // ── OKF Phase 0/3 structured document-grounded telemetry ────────────
    // Observe-only: makes the retrieval pipeline (chunks AND OKF cards)
    // measurable. No behavior change — purely descriptive of what was
    // already decided above.
    if (forceDocumentGrounding) {
      try {
        const pageMatches = modeContextBlock.match(/\[Page (\d+)\]/g) || [];
        const queryMatchedPages = [...new Set(pageMatches.map((m) => Number(m.match(/\d+/)?.[0])))].filter((n) => !Number.isNaN(n));
        const sectionMatches = modeContextBlock.match(/\[Section ([\d.]+)/g) || [];
        const queryMatchedSections = [...new Set(sectionMatches.map((m) => m.replace(/^\[Section /, '')))];
        const retrievedChunkCount = (modeContextBlock.match(/\[Page \d+\]|\[Section [\d.]+/g) || []).length
          || (modeContextBlock ? modeContextBlock.split('\n\n').filter(Boolean).length : 0);
        // topKUsed/tokenBudgetUsed were hardcoded 12/3600. They happened to be
        // correct, but nothing tied them to the values actually applied, so any
        // change to the doc-grounded limits — a rerank stage altering effective
        // topK included — would have made this event lie silently. Read the
        // exported constants instead. This event is gated on
        // forceDocumentGrounding, so the doc-grounded pair is the applicable one.
        const { DOC_GROUNDED_TOP_K, DOC_GROUNDED_TOKEN_BUDGET } =
          require('./services/ModeContextRetriever') as typeof import('./services/ModeContextRetriever');
        telemetryService.track({
          name: 'pi_doc_grounded_retrieval_summary',
          properties: {
            documentGroundedCustomModeActive: activeModeGroundingInfo?.documentGroundedCustomModeActive === true,
            forceDocumentGrounding,
            retrievalSourceUsed: usedRerankPath ? 'hybrid' : 'lexical',
            hybridAttempted: forceDocumentGrounding,
            topKUsed: DOC_GROUNDED_TOP_K,
            tokenBudgetUsed: DOC_GROUNDED_TOKEN_BUDGET,
            retrievedChunkCount,
            retrievedOkfCardCount: okfCardCountForTelemetry,
            queryMatchedPages,
            queryMatchedSections,
            evidencePayloadSize: evidenceBlockForPrompt.length,
            includedHindsightOrProfile: false,
          },
        });
      } catch (_telErr: any) {
        console.warn('[LLMHelper] doc-grounded telemetry emit failed (non-fatal):', _telErr?.message);
      }
    }

    // ── CONTEXT OS H1: typed EvidencePack GOVERNS the factual prompt ────────
    // When the caller supplies a ContextOsGenerationContext AND the flag is on,
    // the typed EvidencePack REPLACES the raw retrieved block as the factual
    // authority: rendered as <turn_context_contract> + <evidence_use_contract> +
    // <evidence_pack>. The legacy `context`/`combinedContext` factual blocks are
    // already excluded from doc-grounded facts (buildDocumentGroundedUserContent
    // uses only `retrievedBlock`), so replacing that block makes the typed pack
    // the SOLE factual source. Flag off / no generation context → unchanged.
    //
    // EVIDENCE-EXECUTION-REPAIR (2026-07-11): when EvidenceResolver already
    // populated `_cog.evidencePack` earlier in this same call (the single
    // canonical retrieval above, ~line 4605), render FROM THAT SAME PACK
    // OBJECT — never rebuild a second pack via buildDocumentEvidencePackFromBlock.
    // Rebuilding from the rendered string would re-parse a NEW pack (different
    // packId, re-derived scores/sourceOwner) and silently overwrite the pack
    // identity the post-stream validator and claim persistence are meant to
    // share (Phase 9's "same object" requirement) — a second, divergent pack
    // for the same turn, exactly the defect class this repair eliminates.
    // buildDocumentEvidencePackFromBlock remains the fallback ONLY for turns
    // EvidenceResolver did not govern (legacy hybrid/lexical retrieval path).
    let contextOsGoverningBlock = '';
    let contextOsGovernedPack: import('./intelligence/context-os').EvidencePack | null = null;
    try {
      const _cog = routeOptions?.contextOsGeneration as import('./intelligence/context-os').ContextOsGenerationContext | undefined;
      const { isIntelligenceFlagEnabled } = require('./intelligence/intelligenceFlags');
      // TurnEvidenceCoordinator (2026-07-17): a non-doc-grounded manual-chat
      // turn (profile-only, JD-only, résumé+JD, …) is governed by a pack the
      // CALLER already fully resolved (ipcHandlers.ts's TurnEvidenceCoordinator)
      // before streamChat was invoked — `_cog.evidencePack` arrives non-null.
      // The doc-grounded-only `forceDocumentGrounding` gate below predates that
      // caller and would otherwise silently skip rendering the pack for these
      // turns, discarding the coordinator's evidence entirely. Widening to
      // "doc-grounded OR the caller already supplied a resolved pack" changes
      // nothing for the doc-grounded path (that branch still resolves via
      // EvidenceResolver above, unaffected) and only ADDS rendering for a
      // pre-resolved, non-doc-grounded governed pack.
      const callerPreResolvedPack = Boolean(_cog?.evidencePack);
      // `!v3OwnedTurn`: WTA passes BOTH contextOsGeneration and a V3-composed
      // prompt. Without this term the pack replaced V3's user prompt wholesale
      // (userContent overwritten below), splicing two governance layers into
      // one turn — the model received V3's system prompt and Context OS's user
      // pack while V3's composed user prompt was silently discarded.
      if (_cog && _cog.govern && !v3OwnedTurn && (forceDocumentGrounding || callerPreResolvedPack) && isIntelligenceFlagEnabled('contextOsEvidencePackEnabled')) {
        const { renderGoverningFactualBlock } = require('./intelligence/context-os') as typeof import('./intelligence/context-os');
        const pack = _cog.evidencePack;
        if (!pack) throw new Error('governed turn missing canonical EvidencePack');
        // Current-screen evidence outranks a TEXT-evidence decline
        // (2026-08-19/29): a refuse/clarify pack judges only the other text
        // universe. Dispatch for either attached pixels or request-scoped
        // browser DOM/screen OCR; the WTA govern block draws the same line.
        const { declineYieldsToAttachedImages: _declineYieldsLLM } = require('./intelligence/context-os') as typeof import('./intelligence/context-os');
        // F-ACC-13 (2026-11-13): the same refusal policy the coordinator sites
        // apply. A refusal pack that does not govern dispatches to the model.
        const { packGovernsGeneration } = require('./intelligence/context-os/refusalPolicy') as typeof import('./intelligence/context-os/refusalPolicy');
        const _refusalYieldsLLM = pack.answerPolicy === 'refuse_insufficient_evidence'
          && !packGovernsGeneration({
            answerPolicy: pack.answerPolicy,
            sourceAuthority: _cog.modeSnapshot?.sourceAuthority ?? null,
            hasReferenceFiles: true,
          });
        if (_declineYieldsLLM({
          answerPolicy: pack.answerPolicy,
          hasAttachedImages: Boolean(imagePaths?.length),
          hasScreenText: routeOptions?.hasScreenText === true,
        })) {
          console.log('[CONTEXT-OS] text-evidence decline yields to current-screen context — dispatching with visual evidence');
        } else if (_refusalYieldsLLM) {
          console.log('[CONTEXT-OS] refusal pack does not govern (refusal policy) — dispatching to the model');
        } else {
        if (pack.answerPolicy === 'ask_clarification') {
          const { recordContextOsBenchmarkAudit } = require('./intelligence/context-os') as typeof import('./intelligence/context-os');
          recordContextOsBenchmarkAudit({
            contract: _cog.contract,
            sourceAuthority: _cog.modeSnapshot.sourceAuthority,
            pack,
            providerDispatch: false,
            terminal: 'clarify',
          });
          // contract.reason is a developer diagnostic (e.g. "sourceAuthority=
          // reference_files_primary; requestedProperty=unknown") and was
          // yielded VERBATIM to a live user (2026-08-11). Reasons are for
          // logs; users get the human question.
          yield 'Which source should I use for that answer?';
          return;
        }
        if (pack.answerPolicy === 'refuse_insufficient_evidence') {
          const { buildInsufficientPropertyAnswer, recordContextOsBenchmarkAudit } = require('./intelligence/context-os') as typeof import('./intelligence/context-os');
          recordContextOsBenchmarkAudit({
            contract: _cog.contract,
            sourceAuthority: _cog.modeSnapshot.sourceAuthority,
            pack,
            providerDispatch: false,
            terminal: 'refuse',
          });
          yield buildInsufficientPropertyAnswer({ property: pack.requestedProperty, sourceOwner: pack.sourceOwner });
          return;
        }
        const rendered = renderGoverningFactualBlock({ ..._cog, evidencePack: pack });
        if (!rendered) throw new Error('governed EvidencePack did not render');
        contextOsGoverningBlock = rendered;
        contextOsGovernedPack = pack;
        // Expose the governing pack back to the caller (validation/claims use
        // the EXACT same pack — Phase 9 identity requirement). A no-op
        // reassignment when `pack` already came from `_cog.evidencePack`.
        (_cog as any).evidencePack = pack;
        } // end visual-context exemption — skip decline AND pack rendering
      }
    } catch (cogErr: any) {
      const governedContext = routeOptions?.contextOsGeneration as import('./intelligence/context-os').ContextOsGenerationContext | undefined;
      if (governedContext?.govern && forceDocumentGrounding) throw cogErr;
      console.warn('[LLMHelper] Context OS evidence-pack governance skipped (non-fatal):', cogErr?.message);
    }

    let userContent: string;
    if (contextOsGoverningBlock) {
      // Typed pack is the factual authority. Question-first/last framing (same
      // shape buildDocumentGroundedUserContent uses) around the typed block.
      // priorContext (referent-only) is preserved for pronoun resolution.
      const referent = callerSuppliedContextForPriorResolution
        ? `\n\n## RECENT CONVERSATION (for pronoun resolution only — not a source of facts)\n${callerSuppliedContextForPriorResolution}`
        : '';
      const governedQuestion = (routeOptions?.contextOsGeneration as import('./intelligence/context-os').ContextOsGenerationContext | undefined)?.turnQuestion?.trim()
        || String(message || '').trim();
      if (!governedQuestion) throw new Error('governed prompt missing immutable turn question');
      userContent = `QUESTION: ${governedQuestion}\n\n${contextOsGoverningBlock}${referent}\n\nNow answer this question using ONLY the evidence_pack above: ${governedQuestion}`;
      void contextOsGovernedPack; // referenced for clarity; pack surfaced via _cog
    } else if (forceDocumentGrounding && evidenceBlockForPrompt) {
      const { buildDocumentGroundedUserContent } = require('./llm/documentGroundedPrompt');
      const shaped = buildDocumentGroundedUserContent({
        question: message,
        retrievedBlock: evidenceBlockForPrompt,
        // F7 fix: pass the sanitized prior-conversation snapshot so follow-up
        // pronoun resolution ("what about the approach mentioned earlier?")
        // works. buildDocumentGroundedUserContent labels this block
        // "for pronoun resolution only — not a source of facts" so it can
        // never be treated as document evidence.
        priorContext: callerSuppliedContextForPriorResolution,
        active: true,
      });
      userContent = shaped || (combinedContext
        ? `CONTEXT:\n${combinedContext}\n\nUSER QUESTION:\n${message}`
        : message);
    } else if (forceDocumentGrounding) {
      // OKF Phase 1 (F6 fix, docGroundedStrictIsolation): retrieval returned
      // NOTHING (no reference files, or all chunks below the relevance
      // floor). Previously this fell through to the generic CONTEXT: shape
      // with combinedContext — which can carry Hindsight recall facts,
      // rolling transcript, or other non-document context — under a header
      // that implies it IS the uploaded material. That lets non-document
      // context substitute for a missing doc-grounded answer (positive
      // isolation gate from the OKF migration plan). When the gate is
      // active we fail closed: answer from the priorContext (pronoun
      // resolution only) plus an explicit instruction that nothing was
      // retrieved, rather than silently promoting non-document context to
      // document evidence.
      const { isDocGroundedStrictIsolationEnabled } = require('./intelligence/intelligenceFlags');
      if (isDocGroundedStrictIsolationEnabled()) {
        const { buildDocumentGroundedUserContent } = require('./llm/documentGroundedPrompt');
        const shaped = buildDocumentGroundedUserContent({
          question: message,
          retrievedBlock: '',
          priorContext: callerSuppliedContextForPriorResolution,
          active: true,
        });
        userContent = shaped || message;
      } else {
        userContent = combinedContext
          ? `CONTEXT:\n${combinedContext}\n\nUSER QUESTION:\n${message}`
          : message;
      }
    } else {
      // ── PROMPT SYSTEM V2 TURN ENVELOPE (flag promptSystemV2) ──────────────
      // The plain (ungoverned, non-doc-grounded) branch only. When the LIVE
      // system prompt for this turn is a v2 composition — checked here, not at
      // entry, because the knowledge intercept may have replaced the prompt —
      // the user content uses the v2 ordering: assembled context first
      // (VERBATIM — it was sanitized upstream), then the tagged newest turn,
      // then the task LAST. Gates:
      //   • combinedContext non-empty — callers that pass their whole blob AS
      //     the message (Recap/Clarify/FUQ/Brainstorm) must not have that blob
      //     mislabeled as the newest turn;
      //   • not a coding answer type — coding user content carries its own
      //     contract machinery;
      //   • message not already enveloped (WTA/FollowUp pre-compose).
      // Any failure falls through to the legacy CONTEXT: shape.
      let v2Turn: string | null = null;
      try {
        const { isV2ComposedPrompt, buildAssembledTurnContentV2, hasV2TurnEnvelope } = require('./llm/promptSystemV2');
        const { isCodingAnswerType } = require('./llm/AnswerPlanner');
        if (combinedContext
            && isV2ComposedPrompt(systemPromptOverride)
            && !hasV2TurnEnvelope(message)
            && !(routeOptions?.answerType && isCodingAnswerType(routeOptions.answerType))) {
          v2Turn = buildAssembledTurnContentV2({ assembledContext: combinedContext, currentTurn: message });
        }
      } catch { v2Turn = null; }
      userContent = v2Turn ?? (combinedContext
        ? `CONTEXT:\n${combinedContext}\n\nUSER QUESTION:\n${message}`
        : message);
      // Same transport normalization the governed path performs below: legacy
      // transports that build from message/context (Ollama/custom) must see
      // the SAME enveloped payload, never a competing raw channel.
      if (v2Turn) {
        message = userContent;
        context = undefined;
        combinedContext = '';
      }
    }

    // Some legacy transports construct their request from `message`/`context`
    // rather than `userContent`. Once a typed pack governs, normalize all
    // transports to the same sole factual payload so Ollama/custom providers
    // cannot receive a competing raw retrieval or transcript channel.
    if (contextOsGoverningBlock) {
      message = userContent;
      context = undefined;
      combinedContext = '';
    }

    // ── FINAL CONTEXT-OS PROMPT BOUNDARY ───────────────────────────────────
    // Validate the EXACT userContent that will be passed to every provider
    // branch. Retrieval success is insufficient: a required family might
    // have been trimmed while rendering or dropped by a legacy transport
    // adapter. This is the LAST chance to fail closed before dispatch.
    let contextOsFinalPromptValidation: import('./intelligence/context-os').FinalPromptEvidenceValidation | undefined;
    if (contextOsGovernedPack) {
      const cog = routeOptions?.contextOsGeneration as import('./intelligence/context-os').ContextOsGenerationContext | undefined;
      if (cog) {
        const { validateFinalPromptEvidence, buildInsufficientPropertyAnswer, recordContextOsBenchmarkAudit, buildRenderedEvidenceManifest } = require('./intelligence/context-os') as typeof import('./intelligence/context-os');
        // Normal governing rendering stores this exact object. The fallback is
        // only for compatibility callers that supplied a prebuilt pack without
        // passing through renderGoverningFactualBlock.
        const manifest = cog.renderedEvidenceManifest ?? buildRenderedEvidenceManifest(contextOsGovernedPack);
        const finalPromptValidation = validateFinalPromptEvidence({
          decision: cog.turnSourceDecision,
          contract: cog.contract,
          pack: contextOsGovernedPack,
          manifest,
          finalUserPrompt: userContent,
        });
        cog.finalPromptValidation = finalPromptValidation;
        contextOsFinalPromptValidation = finalPromptValidation;
        // Current-screen evidence outranks a DECLINE-class boundary refusal
        // (2026-08-19/29, narrowed by code review): a refuse/clarify verdict
        // judges the other text universe only, and the upstream govern-block
        // exemption deliberately lets those packs through. Every OTHER failure
        // reason (structural manifest damage, a missing required family, and
        // above all forbidden_evidence_rendered) still fails CLOSED with any
        // visual channel present. See boundaryDeclineYieldsToAttachedImages.
        const { boundaryDeclineYieldsToAttachedImages: _boundaryYields } = require('./intelligence/context-os') as typeof import('./intelligence/context-os');
        if (!finalPromptValidation.ok && _boundaryYields({
          reason: finalPromptValidation.reason,
          hasAttachedImages: Boolean(imagePaths?.length),
          hasScreenText: routeOptions?.hasScreenText === true,
        })) {
          console.log('[CONTEXT-OS] decline-class boundary validation failure yields to current-screen context — dispatching with visual evidence');
        } else if (!finalPromptValidation.ok) {
          recordContextOsBenchmarkAudit({
            contract: cog.contract,
            sourceAuthority: cog.modeSnapshot.sourceAuthority,
            pack: contextOsGovernedPack,
            providerDispatch: false,
            terminal: 'refuse',
          });
          yield buildInsufficientPropertyAnswer({ property: contextOsGovernedPack.requestedProperty, sourceOwner: contextOsGovernedPack.sourceOwner });
          return;
        }
      }
    }

    // ── CONTEXT OS PROMPT AUDIT (Phase 10, dev/test only) ──────────────────
    // NATIVELY_CONTEXT_OS_PROMPT_AUDIT=1 records a REDACTED structural summary of
    // the final factual prompt (block presence + counts + hashes, NEVER content,
    // keys, or full prompt) to a process-global ring the E2E harness reads. Used
    // to assert the typed pack GOVERNS and no raw legacy factual block leaks.
    // Never enabled in production; content is never logged.
    markH4Stage('prompt_ready', {
      governedByTypedPack: Boolean(contextOsGoverningBlock),
      userContentLength: userContent.length,
    });
    if (process.env.NATIVELY_CONTEXT_OS_PROMPT_AUDIT === '1') {
      try {
        const crypto = require('crypto') as typeof import('crypto');
        const hash = (s: string) => crypto.createHash('sha1').update(s || '').digest('hex').slice(0, 12);
        const uc = userContent;
        const audit = {
          model: this.currentModelId,
          // Correlation key (code-review finding, 2026-07-28) for the
          // impossible-evidence-state shadow gate (ipcHandlers.ts,
          // contextOsImpossibleStateGateShadow) to post-hoc join its own
          // shadow-pack log line against this turn's REAL prompt-audit
          // entry by turnId. Only populated when the coordinator-scoped
          // typed pack governed this turn (contextOsGovernedPack non-null);
          // the legacy raw-string-concat path has no pack here to read a
          // turnId from — closing that gap fully is the coordinator-scope-
          // widening work the design doc defers to Stage 4.
          turnId: contextOsGovernedPack?.turnId ?? null,
          userContentLen: uc.length,
          hasTypedEvidencePack: uc.includes('<evidence_pack'),
          hasTurnContract: uc.includes('<turn_context_contract>'),
          hasEvidenceUseContract: uc.includes('<evidence_use_contract>'),
          // Raw legacy factual markers that MUST be absent when the typed pack governs.
          hasRawCandidateProfile: /<candidate_profile>|<candidate_identity_fact>|<profile_jit_evidence_request>/.test(uc),
          hasRawLongTermMemory: /RELEVANT LONG-TERM MEMORY|<long_term_memory/.test(uc),
          hasRawUploadedReference: /## UPLOADED REFERENCE MATERIAL|## RETRIEVED EXCERPTS FROM UPLOADED DOCUMENT/.test(uc),
          factualBlockCount: [uc.includes('<evidence_pack'), /## UPLOADED REFERENCE MATERIAL|## RETRIEVED EXCERPTS/.test(uc), /<candidate_profile>/.test(uc)].filter(Boolean).length,
          userContentHash: hash(uc),
          governedByTypedPack: Boolean(contextOsGoverningBlock),
        };
        const g = globalThis as any;
        (g.__contextOsPromptAudit ||= []).push(audit);
        if (g.__contextOsPromptAudit.length > 50) g.__contextOsPromptAudit.shift();
      } catch { /* audit never affects the answer */ }
    }

    // Pre-work done; about to dispatch to a provider. The gap from here to the
    // first yielded token is the provider TTFT (connect + prefill of a
    // ~${finalSystemPrompt.length}-char system prompt + ${userContent.length}-char user content).
    if (contextOsGovernedPack) {
      const _cog = routeOptions?.contextOsGeneration as import('./intelligence/context-os').ContextOsGenerationContext | undefined;
      if (_cog) {
        const { recordContextOsBenchmarkAudit } = require('./intelligence/context-os') as typeof import('./intelligence/context-os');
        recordContextOsBenchmarkAudit({
          contract: _cog.contract,
          sourceAuthority: _cog.modeSnapshot.sourceAuthority,
          pack: contextOsGovernedPack,
          providerDispatch: true,
          terminal: 'dispatch',
          promptSources: ['reference_files'],
        });
      }
    }
    markH4Stage('provider_dispatch_start', { model: this.currentModelId });
    _stage(`provider dispatch START (sysPrompt=${finalSystemPrompt.length}c, userContent=${userContent.length}c, model=${this.currentModelId})`);

    if (!this.useOllama && !this.customProvider && !this.activeCurlProvider && this.isAntigravityModel(this.currentModelId)) {
      // Selected-provider text turn (2026-09-07): this was the one remaining
      // bare terminal rung. Measured on the live What-To-Answer path with
      // Antigravity selected: intermittent stalls past the 8s first-token
      // deadline ("AntigravityError: Google request cancelled"), a
      // regeneration on the SAME stalled provider, and the user shown "I don't
      // have enough context from the conversation to answer that yet" /
      // "The model did not produce an answer in time" — a provider stall
      // dressed as a missing-context refusal. The engine gives it a spare rung
      // when one is keyed, or a parallel retry when none is; an image turn
      // gets neither (the spares are text-only). streamWithAntigravity keeps
      // its own local-only throw and assertOutboundScopes, so the rung is no
      // wider a data path than before.
      yield* this.streamSelectedProviderWithFailover({
        id: 'antigravity', name: 'Google Antigravity',
        open: (sig) => this.streamWithAntigravity(userContent, finalSystemPrompt, imagePaths, sig),
        userContent, finalSystemPrompt, thinkingBudget, abortSignal,
        hasImages: Boolean(imagePaths?.length),
      });
      return;
    }

    // ── UNIFIED MULTIMODAL PATH ────────────────────────────────────────────
    // Every image-bearing request goes through the single streaming vision
    // fallback chain (OpenAI → Claude → Gemini → Groq → Natively → local) with
    // first-token commit, per-provider retries, circuit breaking, and speed
    // reordering. This replaces the old per-model multimodal branches below,
    // which would dead-end when the selected model (e.g. `natively`) failed and
    // only Gemini remained. The text-only routing below is unchanged.
    if (isMultimodal && imagePaths && imagePaths.length > 0) {
      // The vision chain answers, never a Fast Response pick. Say so on the
      // turn record: the caller's textTurn() view pinned the pick for its
      // pre-dispatch reads, and would otherwise file this answer's first token
      // under a gateway pick's latency key.
      const visionTurn = this.claimFastTurn(abortSignal);
      if (visionTurn) visionTurn.answered = 'active';
      let visionYielded = false;
      try {
        for await (const chunk of this.streamVisionWithFallback(
          { userContent, message, context, imagePaths, systemPrompt: finalSystemPrompt },
          abortSignal,
        )) {
          visionYielded = true;
          yield chunk;
        }
      } catch (visionErr: any) {
        // Only surface a graceful message if NOTHING was streamed — once the
        // chain commits to a provider it yields tokens and won't throw here.
        console.error('[LLMHelper] Vision fallback chain exhausted:', visionErr?.message || visionErr);
        if (!visionYielded && !abortSignal?.aborted) {
          // Two different situations. "No vision-capable provider configured" =
          // nothing could even be TRIED, and the chain's message says exactly
          // why (it names the gateway and the selected model). Showing the
          // generic "check your OpenAI/Claude/Gemini/Groq keys" there sent an
          // AgentRouter-only user to four providers they never set up, for a
          // model choice they could fix in one click. Otherwise providers were
          // tried and failed, and the generic advice is the right one.
          const reason = String(visionErr?.message || '');
          yield /^No vision-capable provider configured\./.test(reason)
            ? `I can't read screenshots with the current setup. ${reason.replace(/^No vision-capable provider configured\.\s*/, '')}`
            : "I couldn't read the screen just now — all vision models are unavailable. Check your API keys (OpenAI, Claude, Gemini, or Groq) in Settings, or try again in a moment.";
        }
      }
      return;
    }

    // GROQ FAST TEXT OVERRIDE (Text-Only)
    // Two paths: local Groq key → call Groq directly; Natively API only → send fast_mode:true
    // to the server, which serves its own fast tier (Gemini Flash-Lite → MiniMax);
    // it has not routed fast_mode through Groq since the Llama retirements.
    //
    // Gate: only short-circuit to fast paths when the user's picked model is one of
    // the providers fast-mode actually routes to. Otherwise picking Gemini/Claude/OpenAI
    // in the UI is silently ignored because fast-mode returns before model routing runs.
    // Tracks whether ANY provider below has already yielded real text to the
    // consumer. Every catch-and-continue site in this generator must consult it
    // before falling through — see trackCommit.
    const commit = { emitted: false };

    // FAST RESPONSE MODE ON THE BACKGROUND MODEL (2026-09-26). Settings →
    // Background Model is where the user picks what this mode answers with. On
    // Auto (no pick) it is the fastest connected candidate by this user's own
    // measurements (autoFastPick); the ladder below is only the fallback. A pick applies whatever
    // the Active Model is — that is what "instead of your selected model" means —
    // except a local Ollama model: moving that turn to a cloud model is the
    // privacy regression the Ollama rung's comment below rules out. Antigravity
    // returned above and images took the vision chain, so neither reaches here.
    // The pick runs on its own controller, linked to the turn's: guardFastPick
    // can abandon a stalled pick without aborting the turn.
    // The caller already timed this answer and chose its profile identity
    // through textTurn(abortSignal); the turn record makes this dispatch use the
    // same pick, and tells the caller's recorder who actually answered.
    const fastTurn = this.claimFastTurn(abortSignal);
    if (fastTurn) fastTurn.textOnly = !isMultimodal;
    const fastCtl = new AbortController();
    const fastPick = !isMultimodal && !this.useOllama
      ? this.openFastModelStream(userContent, systemPromptOverride, finalSystemPrompt,
        abortSignal ? AbortSignal.any([abortSignal, fastCtl.signal]) : fastCtl.signal, false, fastTurn)
      : null;
    if (fastTurn && !fastPick) fastTurn.answered = 'active';
    let fastPickFailed = false;
    if (fastPick) {
      console.log(`[LLMHelper] ⚡️ Fast Response Mode (Streaming): answering on ${fastPick.auto ? 'the Auto fast tier' : 'the Background Model'} (${fastPick.modelId})`);
      try {
        yield* this.trackCommit(this.guardFastPick(fastPick, fastCtl), commit);
        if (fastTurn) fastTurn.answered = 'pick';
        return;
      } catch (e: any) {
        // A cancelled turn must not start a second provider.
        if (abortSignal?.aborted) return;
        if (commit.emitted) {
          console.warn("[LLMHelper] Background Model fast answer failed AFTER first token — ending stream rather than appending a second answer:", e?.message);
          yield LLMHelper.TRUNCATION_SENTINEL;
          return;
        }
        if (fastTurn) fastTurn.answered = 'rescued';
        this.noteFastPickFailure(fastPick, e);
        fastPickFailed = true;
        console.warn("[LLMHelper] Background Model fast answer failed, falling back:", e?.message);
      }
    }

    // The original Codex → Groq → Natively ladder. Auto now ranks those three
    // with every other candidate (autoFastPick), so this runs only as the
    // FALLBACK after a fast pick failed — never ahead of a ranking that chose
    // otherwise, and never for the user's own endpoint (activeIsSelfHosted).
    const fastModeApplies = fastPickFailed && this.groqFastTextMode && !isMultimodal && (
      this.isCodexAvailable() ||
      this.isGroqModel(this.currentModelId) ||
      this.currentModelId === 'natively'
    ) && !this.isCodexCliModel(this.currentModelId) && !this.activeIsSelfHosted();
    if (fastModeApplies) {
      if (this.isCodexAvailable()) {
        console.log(`[LLMHelper] ⚡️ Fast Mode fallback (Streaming): routing to Codex CLI...`);
        try {
          yield* this.trackCommit(this.streamWithCodexCli(userContent, finalSystemPrompt, true, undefined, abortSignal), commit);
          return;
        } catch (e: any) {
          if (commit.emitted) {
            console.warn("[LLMHelper] Fast Mode fallback on Codex CLI failed AFTER first token — ending stream rather than appending a second answer:", e.message);
            yield LLMHelper.TRUNCATION_SENTINEL;
            return;
          }
          console.warn("[LLMHelper] Fast Mode fallback on Codex CLI failed, falling back:", e.message);
        }
      }
      if (this.groqClient && !this._groqLocalDisabled) {
        console.log(`[LLMHelper] ⚡️ Fast Mode fallback (Streaming): routing to Groq...`);
        try {
          const groqSystem = systemPromptOverride || GROQ_SYSTEM_PROMPT;
          const finalGroqSystem = this.injectLanguageInstruction(groqSystem);
          // Only thread currentModelId when it's actually a Groq model; otherwise
          // we'd send 'natively' or a Gemini ID as the Groq model name → 400.
          const groqModelId = this.isGroqModel(this.cloudSelectionId()) ? this.cloudSelectionId() : GROQ_MODEL;
          // CACHE: pass system separately so Groq prefix-cache hits across turns.
          yield* this.trackCommit(this.streamWithGroq(userContent, groqModelId, finalGroqSystem, abortSignal), commit);
          return;
        } catch (e: any) {
          // A 401 still disables local Groq for the session even post-commit —
          // that is provider bookkeeping, not output, so it runs before the
          // commit guard returns.
          if (typeof e?.message === 'string' && /401|invalid[_\s-]api[_\s-]key/i.test(e.message)) {
            this._groqLocalDisabled = true;
            console.warn("[LLMHelper] Local Groq key rejected (401) — disabling local Groq for the rest of this session. Re-enable by saving a new key in Settings.");
          }
          if (commit.emitted) {
            console.warn("[LLMHelper] Fast Mode fallback on Groq failed AFTER first token — ending stream rather than appending a second answer:", e.message);
            yield LLMHelper.TRUNCATION_SENTINEL;
            return;
          }
          console.warn("[LLMHelper] Fast Mode fallback on Groq failed, falling back:", e.message);
        }
        // Local Groq failed — fall through to Natively if available
      }
      if (this.hasNatively()) {
        // streamWithNatively → generateWithNatively → sends fast_mode:true → server Groq pool
        console.log(`[LLMHelper] ⚡️ Fast Mode fallback (Streaming): routing to the Natively server's fast tier...`);
        try {
          yield* this.trackCommit(this.streamWithNatively(userContent, finalSystemPrompt, undefined, abortSignal), commit);
          return;
        } catch (e: any) {
          // This is the site the 2026-08-12 live capture hit: the server aborted
          // at 61s AFTER streaming 8047 tokens, and the old unconditional
          // fall-through appended a whole second answer to what the user had
          // already read.
          if (commit.emitted) {
            console.warn("[LLMHelper] Natively fast-mode failed AFTER first token — ending stream rather than appending a second answer:", e.message);
            yield LLMHelper.TRUNCATION_SENTINEL;
            return;
          }
          console.warn("[LLMHelper] Natively fast-mode failed, falling back:", e.message);
        }
      }
    }

    // 1. Ollama Streaming
    //
    // DELIBERATELY NOT routed through streamSelectedProviderWithFailover, unlike
    // every cloud rung below. Two independent reasons:
    //   • A parallel retry would load the model TWICE. setModel already unloads
    //     the previous pin precisely so two models are not resident at once; a
    //     hedge would put two concurrent loads on one laptop's RAM and make both
    //     attempts slower than the single attempt it was meant to rescue.
    //   • A cloud spare rung would send the transcript off-device after the user
    //     chose a local model. That is what the provider data-scope system
    //     exists to prevent — a latency fix must not become a privacy
    //     regression.
    // Codex CLI below is excluded for the same two reasons.
    if (this.useOllama) {
      const ollamaSystemPrompt = this.resolveLocalSystemPrompt(finalSystemPrompt);
      yield* this.streamWithOllama(contextOsGoverningBlock ? userContent : message, contextOsGoverningBlock ? undefined : combinedContext || undefined, ollamaSystemPrompt, imagePaths, abortSignal);
      return;
    }

    if (this.isCodexCliModel(this.currentModelId) && this.isCodexAvailable()) {
      yield* this.streamWithCodexCli(userContent, finalSystemPrompt, false, imagePaths, abortSignal);
      return;
    }
    if (this.getCodexSelectionAuthError()) {
      // Manual chat is stopped before it gets here (ipcHandlers); this is the
      // auto-answer path, which answers from the next provider instead.
      console.warn('[LLMHelper] Codex is selected but has no usable ChatGPT sign-in — answering from fallback routing.');
    }

    // 2a. CustomProvider (switchToCustom path) — full SSE-capable streaming
    if (this.customProvider) {
      // This rung used to be TERMINAL — it returned unconditionally, so a user
      // on their own gateway had no failover on the text path at all, and the
      // one mechanism here that turns SLOWNESS into failover (the Natively TTFT
      // race) was unreachable for them. A gateway that connects then goes quiet
      // throws nothing, so no catch fired and nothing fell through.
      //
      // It now runs through the shared fallback engine: a spare rung if the user
      // has one keyed, and a PARALLEL RETRY of the same gateway if they do not.
      // The engine still returns unconditionally afterwards, so the user-facing
      // failure sentence below is still the last word — it just now speaks only
      // once every rung, including the hedge, has failed.
      const commit = { emitted: false };
      try {
        yield* this.trackCommit(
          this.streamSelectedProviderWithFailover({
            id: 'custom',
            name: `Custom (${this.customProvider.name})`,
            open: (sig) => this.streamWithCustom(message, context, imagePaths, finalSystemPrompt, sig),
            userContent, finalSystemPrompt, thinkingBudget, abortSignal,
            hasImages: Boolean(isMultimodal && imagePaths?.length),
          }),
          commit,
        );
      } catch (e: any) {
        if (abortSignal?.aborted) return;
        if (commit.emitted) {
          // Died mid-answer. Appending an error sentence after text the user is
          // already reading would look like a second, contradictory answer —
          // signal truncation instead, as the last-resort rung below does.
          console.warn(`[LLMHelper] Custom provider failed AFTER first token — ending stream: ${e?.message || e}`);
          yield LLMHelper.TRUNCATION_SENTINEL;
          return;
        }
        // Byte-identical to what streamWithCustom used to yield, so this path's
        // UX is unchanged.
        yield typeof e?.status === 'number'
          ? `Error: Custom Provider returned HTTP ${e.status}`
          : 'Error streaming from custom provider.';
      }
      return;
    }

    // 2b. Custom Provider Streaming (via cURL - Non-streaming fallback for now)
    if (this.activeCurlProvider) {
      const response = await this.executeCustomProvider(
        this.activeCurlProvider.curlCommand,
        userContent,
        finalSystemPrompt,
        message,
        context || "",
        imagePaths?.[0],
        this.activeCurlProvider.responsePath
      );
      yield response;
      return;
    }

    // 3. Cloud Provider Routing

    // OpenCode — THE PRIMARY ANSWER PATH. Same lesson as Fluxion/AgentRouter:
    // excluding a family from the vendor predicates fixes misrouting; it does
    // nothing about a dispatch branch that was never written. Without this the
    // turn falls through to the Gemini cascade and is answered on the user's own
    // key, with a log line naming Gemini and nothing naming OpenCode.
    //
    // ONE branch, not four: streamWithOpencode resolves the protocol from the
    // catalogue. Images are forwarded only to a model the catalogue marks
    // vision-capable — a text-only model answers HTTP 200 without having read
    // the screenshot, so "send it and see" is the silent choice, not the
    // permissive one.
    if (this.isOpencodeModel(this.currentModelId) && this.hasOpencodeCredential()) {
      const ocSystem = this.injectLanguageInstruction(
        systemPromptOverride || this.opencodeDefaultSystemPrompt(this.currentModelId),
      );
      const ocSendsImages = Boolean(isMultimodal && imagePaths?.length)
        && this.opencodeModelSupportsVision(this.currentModelId);
      yield* this.streamSelectedProviderWithFailover({
        id: 'opencode',
        name: `OpenCode (${this.opencodeWireModel(this.currentModelId)})`,
        open: (sig) => this.streamWithOpencode(userContent, ocSystem, ocSendsImages ? imagePaths : undefined, sig),
        userContent, finalSystemPrompt: ocSystem, thinkingBudget, abortSignal,
        hasImages: ocSendsImages,
      });
      return;
    }

    // OpenAI
    if (this.isOpenAiModel(this.currentModelId) && this.openaiClient) {
      const openAiSystem = systemPromptOverride || OPENAI_SYSTEM_PROMPT;
      const finalOpenAiSystem = this.injectLanguageInstruction(openAiSystem);
      // Single terminal rung, same as Custom/LiteLLM/NIM: a well-known endpoint
      // is usually fast, but nothing sits behind it, and a stall throws nothing
      // for a catch to see. The engine gives it a spare rung when one is keyed.
      yield* this.streamSelectedProviderWithFailover({
        id: 'openai', name: 'OpenAI',
        open: (sig) => ((isMultimodal && imagePaths)
          ? this.streamWithOpenaiMultimodal(userContent, imagePaths, finalOpenAiSystem, undefined, sig)
          : this.streamWithOpenai(userContent, finalOpenAiSystem, undefined, sig)),
        userContent, finalSystemPrompt: finalOpenAiSystem, thinkingBudget, abortSignal,
        hasImages: Boolean(isMultimodal && imagePaths?.length),
      });
      return;
    }

    // Claude
    if (this.isClaudeModel(this.currentModelId) && this.claudeClient) {
      const claudeSystem = systemPromptOverride || CLAUDE_SYSTEM_PROMPT;
      const finalClaudeSystem = this.injectLanguageInstruction(claudeSystem);
      yield* this.streamSelectedProviderWithFailover({
        id: 'claude', name: 'Claude',
        open: (sig) => ((isMultimodal && imagePaths)
          ? this.streamWithClaudeMultimodal(userContent, imagePaths, finalClaudeSystem, undefined, sig)
          : this.streamWithClaude(userContent, finalClaudeSystem, undefined, sig)),
        userContent, finalSystemPrompt: finalClaudeSystem, thinkingBudget, abortSignal,
        hasImages: Boolean(isMultimodal && imagePaths?.length),
      });
      return;
    }

    // DeepSeek, TEXT turns. An image turn never gets here: the unified vision
    // chain above took it (and since 2026-10-01 seats a selected DeepSeek Flash
    // there). The guard stays so this branch can never send an image itself.
    if (this.isDeepseekModel(this.currentModelId) && this.deepseekClient && !(isMultimodal && imagePaths)) {
      const deepseekSystem = systemPromptOverride || OPENAI_SYSTEM_PROMPT;
      const finalDeepseekSystem = this.injectLanguageInstruction(deepseekSystem);
      yield* this.streamSelectedProviderWithFailover({
        id: 'deepseek', name: 'DeepSeek',
        open: (sig) => this.streamWithDeepseek(userContent, finalDeepseekSystem, undefined, sig),
        userContent, finalSystemPrompt: finalDeepseekSystem, thinkingBudget, abortSignal,
        // No `hasImages` here, unlike every other rung: the guard above already
        // excludes image turns from this branch entirely, so it is always false.
        // Passing it would read as the bug the other five sites exist to avoid.
      });
      return;
    }

    if (this.isOpenRouterModel(this.currentModelId) && this.openrouterClient) {
      const orSystem = this.injectLanguageInstruction(systemPromptOverride || OPENAI_SYSTEM_PROMPT);
      // Same treatment as Custom / LiteLLM / NIM: the upstream OpenRouter picks
      // may be queueing or cold, so this rung gets failover rather than being a
      // single terminal attempt.
      yield* this.streamSelectedProviderWithFailover({
        id: 'openrouter',
        name: `OpenRouter (${this.openrouterWireModel(this.currentModelId)})`,
        open: (sig) => this.streamWithOpenRouter(userContent, orSystem, (isMultimodal && imagePaths) ? imagePaths : undefined, sig),
        userContent, finalSystemPrompt: orSystem, thinkingBudget, abortSignal,
        hasImages: Boolean(isMultimodal && imagePaths?.length),
      });
      return;
    }

    // THE PRIMARY ANSWER PATH. Its absence here was the worst defect in the
    // whole Fluxion integration and the hardest to see: every vendor predicate
    // correctly returns false for a `fluxion/` id, so the turn fell all the way
    // through to step 4's Gemini cascade and was answered by Gemini Flash-Lite
    // on the USER'S OWN GEMINI KEY — the exact silent wrong-vendor billing the
    // prefix exists to prevent, with a log line naming Gemini and nothing
    // anywhere saying Fluxion. On a Fluxion-only profile it instead threw
    // "No AI provider configured" on every typed question.
    //
    // Excluding a family from the predicates fixes MISROUTING to a wrong client;
    // it does nothing about a dispatch branch that was never written. Those are
    // two different bugs and only one of them is ordering.
    if (this.isFluxionModel(this.currentModelId) && this.hasFluxionCredential()) {
      const fxSystem = this.injectLanguageInstruction(systemPromptOverride || OPENAI_SYSTEM_PROMPT);
      // Failover for the same reason as the gateways above, and a stronger one:
      // Fluxion picks its upstream AFTER accepting the request, so a cold or
      // exhausted channel is a normal outcome rather than an exceptional one.
      yield* this.streamSelectedProviderWithFailover({
        id: 'fluxion',
        name: `Sidrune (${this.fluxionWireModel(this.currentModelId)})`,
        open: (sig) => this.streamWithFluxion(userContent, fxSystem, (isMultimodal && imagePaths) ? imagePaths : undefined, sig),
        userContent, finalSystemPrompt: fxSystem, thinkingBudget, abortSignal,
        hasImages: Boolean(isMultimodal && imagePaths?.length),
      });
      return;
    }

    // THE PRIMARY ANSWER PATH for AgentRouter — the branch whose absence was
    // Fluxion's worst defect (see above): without it every vendor predicate
    // correctly refuses an `agentrouter/` id and the turn falls through to the
    // Gemini cascade on the user's own key. Failover for the same reason as
    // Fluxion, sharpened: a rationed Claude/GPT pool answers 402 once the day's
    // batch is gone, which is an expected outcome here, not an exceptional one.
    if (this.isAgentRouterModel(this.currentModelId) && this.hasAgentRouterCredential()) {
      const arSystem = this.injectLanguageInstruction(systemPromptOverride || this.agentRouterDefaultSystemPrompt(this.currentModelId));
      const arSendsImages = Boolean(isMultimodal && imagePaths?.length)
        && this.agentRouterModelSupportsVision(this.currentModelId);
      yield* this.streamSelectedProviderWithFailover({
        id: 'agentrouter',
        name: `AgentRouter (${agentRouterWireModel(this.currentModelId)})`,
        open: (sig) => this.streamWithAgentRouter(userContent, arSystem, arSendsImages ? imagePaths : undefined, sig),
        userContent, finalSystemPrompt: arSystem, thinkingBudget, abortSignal,
        hasImages: arSendsImages,
      });
      return;
    }

    if (this.isNvidiaNimModel(this.currentModelId) && this.nvidiaNimClient) {
      const nimSystem = this.injectLanguageInstruction(systemPromptOverride || OPENAI_SYSTEM_PROMPT);
      // Same treatment as Custom and LiteLLM: a self-hosted NIM endpoint may be
      // cold-starting a container, and this branch had neither failover nor an
      // exception to fall through on.
      yield* this.streamSelectedProviderWithFailover({
        id: 'nvidia_nim',
        name: `NVIDIA NIM (${this.currentModelId.replace('nvidia_nim/', '')})`,
        open: (sig) => this.streamWithNvidiaNim(userContent, nimSystem, (isMultimodal && imagePaths) ? imagePaths : undefined, sig),
        userContent, finalSystemPrompt: nimSystem, thinkingBudget, abortSignal,
        hasImages: Boolean(isMultimodal && imagePaths?.length),
      });
      return;
    }

    // LiteLLM (OpenAI-compatible proxy). The proxy decides vision support, so
    // images are forwarded through when present.
    if (this.isLiteLLMModel(this.currentModelId) && this.litellmClient) {
      const litellmSystem = systemPromptOverride || OPENAI_SYSTEM_PROMPT;
      const finalLitellmSystem = this.injectLanguageInstruction(litellmSystem);
      // Same treatment as the Custom rung above: a LiteLLM gateway is an address
      // we have not measured, fronting an upstream we cannot see, and this branch
      // had no failover and no exception on a stall.
      yield* this.streamSelectedProviderWithFailover({
        id: 'litellm',
        name: `LiteLLM (${this.currentModelId.replace('litellm/', '')})`,
        open: (sig) => this.streamWithLiteLLM(userContent, finalLitellmSystem, (isMultimodal && imagePaths) ? imagePaths : undefined, sig),
        userContent, finalSystemPrompt: finalLitellmSystem, thinkingBudget, abortSignal,
        hasImages: Boolean(isMultimodal && imagePaths?.length),
      });
      return;
    }

    // 9Router (self-hosted OpenAI-compatible fallback proxy). It picks its
    // upstream AFTER accepting the request, so images are forwarded through and
    // the chosen upstream decides whether it can read them — same contract as
    // the LiteLLM rung above.
    if (this.isNinerouterModel(this.currentModelId) && this.ninerouterClient) {
      const ninerouterSystem = this.injectLanguageInstruction(systemPromptOverride || OPENAI_SYSTEM_PROMPT);
      // Images go only to a model the catalogue says can read them. This is the
      // PRIMARY chat path, and it was the one of four dispatch sites that
      // forwarded them ungated while the non-streaming cascade and the vision
      // chain both gated. The asymmetry mattered because 9Router returns HTTP
      // 200 for an image sent to a text-only model: nothing errors, the upstream
      // simply answers without having seen it. Forwarding was therefore not the
      // permissive choice, it was the silent one.
      const ninerouterSendsImages = Boolean(isMultimodal && imagePaths?.length)
        && this.ninerouterModelSupportsVision(this.currentModelId);
      // Failover for the reason the Fluxion rung gives, squared: 9Router is
      // ITSELF a fallback ladder, so a stall here can be a cold upstream two
      // hops away rather than anything wrong with the request.
      yield* this.streamSelectedProviderWithFailover({
        id: 'ninerouter',
        name: `9Router (${this.ninerouterWireModel(this.currentModelId)})`,
        open: (sig) => this.streamWithNinerouter(userContent, ninerouterSystem, ninerouterSendsImages ? imagePaths : undefined, sig),
        userContent, finalSystemPrompt: ninerouterSystem, thinkingBudget, abortSignal,
        hasImages: ninerouterSendsImages,
      });
      return;
    }

    // Groq (Text + Multimodal)
    //
    // NOT routed through streamSelectedProviderWithFailover, unlike the other
    // cloud rungs. Groq is the one branch that ALREADY falls through — its error
    // ladder below (auth-failure disable, over-capacity, the commit.emitted
    // guard) drops into the Natively TTFT race, so a Groq user already reaches a
    // multi-rung recovery on error. The only gap is a STALL, and that gap is not
    // worth wrapping a carefully-built ladder to close: Groq's healthy first
    // token is sub-second, and the wrap would sit between those branches and
    // their fall-through.
    if (this.isGroqModel(this.currentModelId) && this.groqClient) {
      try {
        if (isMultimodal && imagePaths) {
          // Route multimodal to Groq Llama 4 Scout (vision-capable)
          const groqSystem = systemPromptOverride || OPENAI_SYSTEM_PROMPT;
          const finalGroqSystem = this.injectLanguageInstruction(groqSystem);
          yield* this.trackCommit(this.streamWithGroqMultimodal(userContent, imagePaths, finalGroqSystem, abortSignal), commit);
          return;
        }
        // Text-only Groq
        const groqSystem = systemPromptOverride ? baseSystemPrompt : GROQ_SYSTEM_PROMPT;
        const finalGroqSystem = this.injectLanguageInstruction(groqSystem);
        // CACHE: pass system separately so Groq prefix-cache hits across turns.
        yield* this.trackCommit(this.streamWithGroq(userContent, this.currentModelId, finalGroqSystem, abortSignal), commit);
        return;
      } catch (e: any) {
        // 413 / 429 / 5xx on Groq → fall through to Natively / Gemini cascade
        // instead of letting the error propagate to the renderer's "couldn't
        // get a response" toast. Groq's TPM ceiling (12k) is too small for
        // long custom-mode prompts; the user's actual answer path lives in
        // the providers below.
        const msg = String(e?.message || '');
        const isOverCapacity = /413|rate_limit_exceeded|tokens? per minute|TPM|429/i.test(msg);
        const isAuthFailure = /401|invalid[_\s-]api[_\s-]key/i.test(msg);
        if (isAuthFailure) {
          this._groqLocalDisabled = true;
          console.warn('[LLMHelper] Local Groq key rejected (401) — disabling local Groq for the rest of this session.');
        }
        if (isOverCapacity) {
          console.warn('[LLMHelper] Groq over capacity (413/429), falling through to Natively/Gemini cascade:', msg.slice(0, 120));
        } else {
          // Unknown error — log and fall through anyway so the user still gets an answer
          console.warn('[LLMHelper] Groq streaming failed, falling through:', msg.slice(0, 120));
        }
        // A post-commit failure must NOT fall through: the providers below
        // would append a second, complete answer to the partial the user has
        // already read. Provider bookkeeping (the 401 disable above) still
        // applies; only the fall-through is suppressed.
        if (commit.emitted) {
          console.warn('[LLMHelper] Groq failed AFTER first token — ending stream rather than appending a second answer:', msg.slice(0, 120));
          yield LLMHelper.TRUNCATION_SENTINEL;
          return;
        }
        // Fall through to Natively at line ~5435
      }
    }

    // 3b. Natively API — TTFT RACE (REPORT_TO_CHATGPT §21 L1 / §18)
    // Was: serial Natively→Groq→Gemini waterfall that only fell over on a
    // THROW. A provider that connected then stalled before the first token
    // blocked the user for up to the 10s connect budget with no fallback.
    // Now: a commit-point TTFT race. Each provider is opened but not forwarded
    // until its first token races a 2.5s budget; the first to produce a token
    // wins and we commit. A stalled/erroring primary fails over fast. Identical
    // answer contract to every provider (same finalSystemPrompt), so the race
    // winner does not change answer STYLE — only who serves it. Multimodal with
    // images keeps the dedicated Groq-multimodal path (vision is handled by the
    // separate vision fallback when a vision model is selected).
    // The last provider error seen on the way down, so an exhausted chain can say
    // "the providers failed" rather than "none is configured" (F-ACC-10).
    let lastProviderError: unknown = null;
    if (this.currentModelId === 'natively') {
      // Bug found during Phase 2 harness investigation (2026-07-27): this gate
      // used to check CredentialsManager.getNativelyApiKey() directly, which
      // is false in the E2E test profile (a fresh userDataDir has no stored
      // key). `hasNatively()` already encodes the exact same "real key OR
      // NATIVELY_E2E local-test bypass" logic used by streamWithNatively
      // itself (which this whole block ultimately opens) and by the
      // last-resort fallback rung below (~line 5738) — this call site was the
      // one place still duplicating the check without the E2E branch, so an
      // E2E-driven request could never reach the Natively gateway at all and
      // silently fell through to direct Gemini, unable to test the gateway's
      // own cascade/fallback/quota logic. See docs/answer-pipeline-rebuild/
      // 02_STATUS.md for the full trace (zero backend [Chat/Stream] log
      // lines despite 76 successful harness reps was the smoking gun).
      if (this.hasNatively()) {
        const textProviders: TextStreamProvider[] = [];
        let prio = 0;
        // Primary: Natively (fast connect budget — TTFT race handles slow prefill).
        // Per-provider TTFT override: the gateway's server-side chain falls back to
        // MiniMax (a STRONG frontier fallback) when the Gemini chain is down, and
        // MiniMax's first token lands at 3.3-7.7s. The shared text default of 2.5s
        // (DEFAULT_TEXT_FALLBACK_CONFIG) would abort that gateway stream before
        // MiniMax ever emits a token, defeating the fallback and failing over to the
        // client-side Groq/Gemini providers that are typically ALSO down in that
        // scenario. 8s (= LIVE_TOTAL_HARD_TIMEOUT_MS, the outer live ceiling) lets a
        // slow-MiniMax gateway commit while still failing over fast on a genuinely
        // dead gateway. Mirrors the vision path, which already sets FLASH_TTFT_MS here.
        textProviders.push({
          id: 'natively', name: 'Natively API', isLocal: false, priority: prio++,
          ttftTimeoutMs: NATIVELY_TEXT_TTFT_MS,
          open: (sig) => this.streamWithNatively(userContent, finalSystemPrompt, imagePaths, sig, INTERACTIVE_CONNECT_TIMEOUT_MS),
        });
        // Fallback: Groq (key more commonly available than Gemini).
        if (this.groqClient) {
          if (isMultimodal && imagePaths) {
            const finalGroqSystem = this.injectLanguageInstruction(systemPromptOverride || OPENAI_SYSTEM_PROMPT);
            textProviders.push({
              id: 'groq', name: 'Groq (multimodal)', isLocal: false, priority: prio++,
              open: (sig) => this.streamWithGroqMultimodal(userContent, imagePaths, finalGroqSystem, sig),
            });
          } else {
            const finalGroqSystem = this.injectLanguageInstruction(systemPromptOverride ? baseSystemPrompt : GROQ_SYSTEM_PROMPT);
            textProviders.push({
              id: 'groq', name: 'Groq', isLocal: false, priority: prio++,
              // intentional: emergency fallback uses stable GROQ_MODEL baseline, not currentModelId.
              open: (sig) => this.streamWithGroq(userContent, GROQ_MODEL, finalGroqSystem, sig),
            });
          }
        }
        // Fallback: Gemini Flash (cheap, fast) then Pro.
        if (this.client) {
          textProviders.push({
            id: 'gemini_flash', name: `Gemini Flash`, isLocal: false, priority: prio++,
            open: (sig) => this.streamWithGeminiModel(userContent, GEMINI_FLASH_MODEL, imagePaths, finalSystemPrompt, sig, thinkingBudget),
          });
        }
        // Fallback: Antigravity, if signed in. Seated after Gemini Flash because
        // its TTFT is the slower of the two, so the cheap rung keeps first
        // refusal.
        //
        // SCOPE, because it is easy to over-read: this ladder is the
        // `currentModelId === 'natively'` branch, so what this rung buys is a
        // Natively-selected user reaching Antigravity when the Natively API is
        // down. It is NOT general text failover — a selected provider is still
        // one terminal rung, which is a separate gap and not one this change
        // closes.
        const antigravityTextModel = this.antigravityFallbackModel();
        if (antigravityTextModel) {
          textProviders.push({
            id: 'antigravity', name: `Antigravity (${antigravityTextModel})`, isLocal: false, priority: prio++,
            open: (sig) => this.streamWithAntigravity(userContent, finalSystemPrompt, imagePaths, sig, `antigravity:${antigravityTextModel}`),
          });
        }
        // Fallback: configured-but-not-active Custom provider (e.g. OpenRouter).
        // For a Natively-selected user, the configured custom list is the only
        // path that reaches a paid third-party gateway once Natively + Gemini are
        // dead. Image-bearing requests skip this rung (custom providers typically
        // can't carry images unless explicitly multimodal-flagged) — the vision
        // chain at streamVisionWithFallback handles image scenarios.
        //
        // streamWithCustom reads `this.customProvider` from the instance, so we
        // install the picked one for the duration of the race and restore in
        // the outer finally below. The race is bounded — install/restore is a
        // synchronous span, no concurrent streams see the temporary install.
        const raceCustomRestore = this.installConfiguredCustomForRace(textProviders, message, context, finalSystemPrompt, isMultimodal, imagePaths);

        // Let a configured spare actually land when the gateway stalls
        // (2026-09-10). Measured with api.natively.software flapping and a
        // working Gemini key on file: the natively rung timed out at its 4 s
        // connect budget, was retried (cfg.maxAttempts 2) for another 4 s, and
        // the Gemini spare then opened with ~5 s left under the 13 s live
        // ceiling but only the shared 2.5 s ttft budget — "Gemini Flash attempt
        // 1/2: timeout | 2/2: timeout" on every turn, regeneration repeated the
        // same order, and the user saw "The model did not produce an answer in
        // time". Real telemetry puts Gemini Flash's first token at p50 1.5 s /
        // p90 9.6 s, so 2.5 s was never a budget the spare could meet.
        //   • natively: ONE attempt when a spare exists. A connect timeout is a
        //     gateway that is not answering; the second attempt cost 4 s and
        //     landed on none of the measured turns. A single-provider user keeps
        //     both attempts (nothing behind natively is worth the time).
        //   • spares: the same 8 s first-token budget the natively rung gets;
        //     the outer live ceiling (raceStreamWithDeadline) still bounds the
        //     whole turn, so this cannot extend a turn past 13 s.
        if (textProviders.length > 1) {
          for (const rung of textProviders) {
            if (rung.id === 'natively') rung.maxAttempts = 1;
            else if (rung.ttftTimeoutMs == null) rung.ttftTimeoutMs = NATIVELY_TEXT_TTFT_MS;
          }
        }

        if (textProviders.length > 0) {
          const ordered = orderTextByHealth(textProviders, this.textHealth, Date.now());
          const raceStart = Date.now();
          let committedProvider: string | null = null;
          telemetryService.track({ name: 'provider_race_started', properties: { candidates: ordered.map(p => p.id), path: 'text' } });
          // Wrap each provider's open() so we can record which one wins (first
          // token committed). The engine itself records TTFT EWMA into textHealth.
          const instrumented = ordered.map((p) => ({
            ...p,
            open: (sig: AbortSignal, attempt: number) => {
              const inner = p.open(sig, attempt);
              return (async function* () {
                for await (const tok of inner) {
                  // Attribute the win to the first NON-EMPTY token, mirroring the
                  // engine's own commit predicate (it rejects whitespace-only /
                  // non-string first tokens as 'empty-stream' and falls past). A
                  // looser "first token" check would mis-fire provider_race_won
                  // for a provider the engine then discards, and latch
                  // committedProvider to that loser so the real winner never
                  // emits. (debugger Finding 2.)
                  if (!committedProvider && typeof tok === 'string' && tok.trim().length > 0) {
                    committedProvider = p.id;
                    telemetryService.track({
                      name: 'provider_race_won',
                      provider: p.id,
                      durationMs: Date.now() - raceStart,
                      properties: { path: 'text', ttftMs: Date.now() - raceStart },
                    });
                  }
                  yield tok;
                }
              })();
            },
          }));
          try {
            // rethrowAfterCommit: the catch below assumed the engine throws when
            // the committed rung dies, but its default is a silent return — the
            // partial answer then read as complete (forensics 2026-11-13, F-ACC-01).
            yield* this.trackCommit(runStreamingTextFallback(instrumented, this.textHealth, { ...DEFAULT_TEXT_FALLBACK_CONFIG, rethrowAfterCommit: true }, {}, abortSignal), commit);
            return;
          } catch (raceErr: any) {
            // runStreamingTextFallback is commit-point-safe INTERNALLY (it never
            // switches rungs after a rung's first token). That guarantee stops
            // duplication inside the engine — it does not stop it here: if the
            // committed rung dies mid-stream the engine throws, and the old
            // unconditional fall-through handed the turn to the Gemini block,
            // which would append a second complete answer to what the user had
            // already read. This is the primary text path, so it is the site
            // where that would happen most often.
            if (commit.emitted) {
              // A cancel is not a truncation: end quietly, as before.
              if (abortSignal?.aborted) return;
              console.warn('[LLMHelper] Text TTFT race failed AFTER first token — ending stream rather than appending a second answer:', raceErr?.message);
              yield LLMHelper.TRUNCATION_SENTINEL;
              return;
            }
            lastProviderError = raceErr;
            console.warn('[LLMHelper] Text TTFT race exhausted, falling through to Gemini:', raceErr?.message);
            telemetryService.track({ name: 'provider_error', durationMs: Date.now() - raceStart, properties: { path: 'text', stage: 'race_exhausted' } });
            // Fall through to the Gemini block below as the final safety net.
          } finally {
            // Restore this.customProvider in case installConfiguredCustomForRace
            // swapped it for the duration of the race.
            if (raceCustomRestore) raceCustomRestore();
          }
        }
      }
      // No key or all fallbacks failed — fall through to Gemini
    }

    // 4. Gemini Routing & Fallback
    if (this.client) {
      // CACHE: pass system prompt via `systemInstruction` so it is structurally
      // separated from per-request user content. Static content also leads in
      // `userContent` is not the case — userContent is dynamic — so the system
      // instruction channel is the cacheable surface for Gemini.
      //
      // SERIAL GEMINI CASCADE (full ladder flash-lite → flash → pro). The user's
      // selected Gemini model is the STARTING rung and the cascade falls FORWARD
      // (toward more capable) from there: pick Pro → Pro only; pick Flash →
      // Flash→Pro; default/flash-lite (and non-Gemini selections that fell
      // through to here) → full ladder. No tail-latency hedge. The commit-point-
      // safe engine (textStreamFallback) guarantees a provider that has yielded
      // its first token is never switched mid-stream. See streamGeminiTextCascade.
      //
      // If the cascade throws, NOTHING was yielded (it only throws pre-commit, or
      // aborts the whole chain on a permanent shared-key failure — expired key /
      // no credits / 401/403). In that case fall through to a DIFFERENT provider
      // (Natively below) instead of failing the whole answer: a dead Gemini key
      // should not take the live answer down when another provider is configured.
      let geminiYielded = false;
      try {
        for await (const chunk of this.streamGeminiTextCascade(userContent, imagePaths, finalSystemPrompt, abortSignal, thinkingBudget)) {
          geminiYielded = true;
          // Mirror into the generator-wide commit state so the last-resort
          // providers below observe the same fact this block already tracks.
          if (typeof chunk === 'string' && chunk.trim().length > 0) commit.emitted = true;
          yield chunk;
        }
        return;
      } catch (e: any) {
        // Mid-stream: cannot switch providers (would append a second full
        // answer onto the partial one the user is already reading).
        //
        // Code-review 2026-08-13: this was the last post-commit site still
        // THROWING while the other eight yield TRUNCATION_SENTINEL and return.
        // A throw bypasses _streamChatTracked's sentinel branch entirely, so
        // outcome.truncated stayed false, `gemini-stream-done` was never sent,
        // and ipcHandlers ran its generation-FAILURE path — an error banner
        // over an answer the user had already partly read. Since the Gemini
        // cascade is the primary text path, the branch's whole `incomplete`
        // signal was dead exactly where it mattered most. A caller abort still
        // throws: that is a cancellation, not a truncated answer.
        if (abortSignal?.aborted) throw e;
        if (geminiYielded) {
          console.warn('[LLMHelper] Gemini cascade failed AFTER first token — ending stream rather than appending a second answer:', e?.message || e);
          yield LLMHelper.TRUNCATION_SENTINEL;
          return;
        }
        lastProviderError = e;
        console.warn('[LLMHelper] Gemini cascade failed pre-commit — falling through to next provider:', e?.message || e);
        // fall through to the Natively last-resort below
      }
    }

    // 5. Last-resort: Natively API. Reached when no Gemini client is configured,
    // OR the Gemini cascade above failed pre-commit (e.g. an expired/no-credit
    // key took out all three rungs). A dead primary provider should fall through
    // to a different one rather than failing the answer.
    if (this.hasNatively()) {
      try {
        yield* this.trackCommit(this.streamWithNatively(userContent, finalSystemPrompt, imagePaths, abortSignal), commit);
        return;
      } catch (e: any) {
        if (commit.emitted) {
          console.warn('[LLMHelper] Natively last-resort failed AFTER first token — ending stream rather than appending a second answer:', e.message);
          yield LLMHelper.TRUNCATION_SENTINEL;
          return;
        }
        lastProviderError = e;
        console.warn('[LLMHelper] Natively last-resort fallback failed:', e.message);
      }
    }

    // 6. Last-resort: configured-but-not-selected Custom provider (e.g. OpenRouter
    // via cURL). This is the path that the user's bug report hits: they have an
    // OpenRouter key configured but selected Gemini as their primary model.
    // `this.customProvider` is null in that scenario (setModel wipes it on a
    // non-custom selection), so the early-return at the top of _streamChatInner
    // does not fire. We consult `this.configuredCustomProviders` (preserved
    // across setModel) and temporarily install the picked one as the active
    // customProvider for the duration of the streamWithCustom call only.
    //
    // Text-only — if a multimodal request falls through to here, skip the custom
    // rung (it may silently drop the image) and let the final throw fire. The
    // vision chain at streamVisionWithFallback is the correct place for image-
    // carrying custom providers (customProviderSupportsVision gates it).
    const configuredCustom = this.pickConfiguredCustomProviderForFallback();
    // Local-only guard: a user who explicitly opted into local-only mode
    // (settings flag isLocalOnlyMode=true) MUST NOT have a saved custom cloud
    // gateway fire as a fallback. streamWithCustom has no internal
    // isLocalOnlyMode guard (unlike every other cloud provider below), so the
    // gate lives here. Same guard is mirrored in installConfiguredCustomForRace
    // so the Natively TTFT race also respects local-only.
    if (configuredCustom && !this.isLocalOnlyMode && !(isMultimodal && imagePaths)) {
      const prevCustom = this.customProvider;
      this.customProvider = configuredCustom;
      // One-shot telemetry — only log the first time the fallback consults the
      // configured custom list (so the log isn't spammed on every chat).
      if (!this.configuredCustomSkipLogged) {
        this.configuredCustomSkipLogged = true;
        console.log(`[LLMHelper] Falling back to configured custom provider "${configuredCustom.name}" — currentModelId is ${this.currentModelId} and no cloud provider answered.`);
      }
      try {
        yield* this.trackCommit(this.streamWithCustom(message, context, undefined, finalSystemPrompt, abortSignal), commit);
        return;
      } catch (e: any) {
        if (commit.emitted) {
          // Nothing left to fall through to — but throwing here would surface a
          // provider error over an answer the user has already partly read.
          console.warn(`[LLMHelper] Configured custom last-resort failed AFTER first token — ending stream: ${e?.message || e}`);
          yield LLMHelper.TRUNCATION_SENTINEL;
          return;
        }
        lastProviderError = e;
        console.warn(`[LLMHelper] Configured custom last-resort failed: ${e?.message || e}`);
      } finally {
        // Restore — never leave a non-active customProvider on the instance,
        // since downstream code (assertOutboundScopes, vision chain, etc.) reads
        // this.customProvider and would otherwise fire for the wrong provider.
        this.customProvider = prevCustom;
      }
    }

    throw this.exhaustedChainError(lastProviderError);
  }

  /**
   * Fake-stream for Natively API (non-streaming endpoint).
   * Yields the full response in small word-batches so the UI typing effect still plays.
   * Throws on empty response so the fallback chain tries the next provider.
   */
  private async * streamWithNatively(userContent: string, systemPrompt?: string, imagePaths?: string[], abortSignal?: AbortSignal, connectTimeoutMs: number = INTERACTIVE_CONNECT_TIMEOUT_MS, directMode = false): AsyncGenerator<string, void, unknown> {
    // Local-only + outbound-scope guards, matching streamWithGeminiModel and
    // streamWithGroq. This method was the ONE cloud stream sibling carrying
    // neither, which went unnoticed while natively was only ever reached from
    // the server cascade. Adding it as a text SPARE RUNG made the gap
    // reachable from a user-selected provider: measured, a local-only user
    // whose gateway stalled had the turn failed over to natively-api and their
    // transcript sent off-device. The scope assert is a backstop (denied
    // evidence is stripped upstream), but local-only is NOT enforced by
    // stripping — nothing else stands between this call and the network.
    if (this.isLocalOnlyMode) throw new Error('Cloud providers disabled in local-only mode');
    this.assertOutboundScopes('natively', userContent, imagePaths);
    // ── REAL SSE STREAM (replaces the fake word-by-word simulation) ──────────
    // Previous implementation called generateWithNatively() (blocking, waited for
    // the full response), then drip-fed words with setTimeout delays — pure theater.
    // This version opens a streaming fetch and yields tokens as the server generates
    // them, cutting time-to-first-token from ~3s to ~80ms.
    // E2E: when driving a locally-run backend with NATIVELY_LOCAL_TEST_AUTH=1, the
    // app authenticates via the local-test header instead of a real key/trial. Only
    // active when NATIVELY_E2E=1 AND the token env is set, so it can never affect a
    // shipped app or a normal run.
    const e2eLocalToken =
      process.env.NATIVELY_E2E === '1' ? (process.env.NATIVELY_E2E_LOCAL_TEST_TOKEN || '') : '';
    let nativelyKey = this.nativelyKey;
    if (!nativelyKey) {
      const { CredentialsManager } = require('./services/CredentialsManager');
      nativelyKey = CredentialsManager.getInstance().getNativelyApiKey() || null;
    }
    if (!nativelyKey && !e2eLocalToken) throw new Error('Natively API key not set');

    const body: Record<string, unknown> = {
      messages: [{ role: 'user', content: userContent }],
      stream: true,
    };
    // Direct Assist must preserve the selected gateway path. Legacy fast mode
    // is an implicit server-side model substitution, so it is never sent for a
    // direct request.
    if (!directMode && this.groqFastTextMode) body.fast_mode = true;
    if (systemPrompt) body.system = systemPrompt;
    if (!directMode && this.aiResponseLanguage) {
      // 'auto' AND 'English' are both forwarded — the server injects for each.
      // English used to be excluded here, which (together with the empty prompt
      // suffix above) left an English-pinned turn with no directive at all.
      body.language = this.aiResponseLanguage;
    }

    // Attach images — compress before sending (same as non-streaming generateWithNatively).
    // Retina screenshots are 2-5 MB PNG; the Natively API body limit is 4 MB.
    // Resize to max 1920px and encode as JPEG 85% — typically 200-250 KB per image.
    // 4 screenshots × ~278KB base64 = ~1.1 MB, well within the 4 MB server limit.
    if (imagePaths?.length) {
      const images: { mime_type: string; data: string }[] = [];
      // Screenshots that could not be attached → images_failed (see generateWithNatively).
      let imagesFailed = 0;
      for (const p of imagePaths) {
        if (fs.existsSync(p)) {
          try {
            // Usually made already, right after ⌘/Ctrl+H (services/screen/preparedJpeg).
            // sharp first, Electron's nativeImage when sharp cannot encode it.
            const compressed = await preparedJpeg(p, NATIVELY_API_JPEG);
            images.push({ mime_type: 'image/jpeg', data: compressed.toString('base64') });
          } catch (compressErr: any) {
            // Last resort: the file as it is, labelled by its real type.
            console.warn(
              '[LLMHelper] streamWithNatively: image compression failed, sending raw:',
              directMode ? '[details omitted]' : compressErr.message,
            );
            let imageData: Buffer;
            try {
              imageData = await fs.promises.readFile(p);
            } catch (readErr: any) {
              if (directMode) {
                throw new DirectAssistError('INVALID_ATTACHMENT', 'The image attachment is no longer available.');
              }
              console.warn('[LLMHelper] streamWithNatively: screenshot could not be read, skipping:', readErr?.message);
              imagesFailed++;
              continue;
            }
            if (imageData.length > 500 * 1024) {
              if (directMode) {
                throw new DirectAssistError('INVALID_ATTACHMENT', 'The image attachment could not be prepared for the selected provider.');
              }
              console.warn('[LLMHelper] streamWithNatively: raw fallback image too large, skipping:', directMode ? '[path omitted]' : p);
              imagesFailed++;
              continue;
            }
            if (isPngOrJpeg(imageData)) {
              if (directMode) {
                throw new DirectAssistError('INVALID_ATTACHMENT', 'The image attachment could not be read.');
              }
              console.warn('[LLMHelper] streamWithNatively: screenshot is unreadable (both encoders failed on a PNG/JPEG), skipping:', p);
              imagesFailed++;
              continue;
            }
            const { imageMimeTypeFromPath } = require('./utils/curlUtils') as typeof import('./utils/curlUtils');
            images.push({ mime_type: imageMimeTypeFromPath(p), data: imageData.toString('base64') });
          }
        } else if (directMode) {
          throw new DirectAssistError('INVALID_ATTACHMENT', 'The image attachment is no longer available.');
        } else {
          imagesFailed++;
        }
      }
      if (images.length) body.images = images;
      if (imagesFailed > 0) body.images_failed = imagesFailed;
    }

    // WIDEN-ONLY. Returns `connectTimeoutMs` unchanged unless this network has
    // been measured to need longer — a 4s connect timer has already killed a
    // working vision request in this app by a 6ms margin, so evidence may only
    // ever buy a slow network more room, never less.
    const effectiveConnectTimeoutMs = (() => {
      try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { applyAdaptiveConnectTimeout } = require('./llm/performance/wiring');
        return applyAdaptiveConnectTimeout(connectTimeoutMs, { llmHelper: this });
      } catch { return connectTimeoutMs; }
    })();

    // E2E-only (NATIVELY_E2E=1): the request body as sent, minus image bytes.
    // The what-to-answer path layers the legacy transcript packet under V3's
    // composed prompt, so the meeting-memory harness must read what actually
    // left the app, not what one layer composed.
    if (process.env.NATIVELY_E2E === '1') {
      try {
        const g = globalThis as unknown as { __nativelyE2eOutbound?: unknown[] };
        const ring = g.__nativelyE2eOutbound ?? (g.__nativelyE2eOutbound = []);
        ring.push({ at: Date.now(), system: body.system ?? null, message: body.message ?? body.messages ?? null });
        if (ring.length > 20) ring.splice(0, ring.length - 20);
      } catch { /* harness capture only */ }
    }

    const endpointUrl = `${NATIVELY_API_URL}/v1/chat`;
    const requestId = makeRequestId('nat_stream');
    const nativelyProbe = this.assertNativelyNotBlocked(requestId);
    const streamStartedAt = nowMs();
    let responseStartedAt = 0;
    let firstTokenAt = 0;
    let tokenCount = 0;
    let charCount = 0;
    let serverRequestId: string | null = null;
    let responseStatus: number | null = null;
    let providerModel: string | null = null;

    // When the key is the trial sentinel, authenticate with the real trial token.
    const streamHeaders: Record<string, string> = {
      'Content-Type': 'application/json',
      'Accept': 'text/event-stream',
      'X-Request-Id': requestId,
      ...nativelyIdentityHeaders(),
    };
    if (e2eLocalToken) {
      streamHeaders['x-natively-local-test'] = e2eLocalToken;
    } else if (nativelyKey === TRIAL_SENTINEL_KEY) {
      const { CredentialsManager } = require('./services/CredentialsManager');
      const trialToken = CredentialsManager.getInstance().getTrialToken();
      if (!trialToken) { this.noteNativelyNoAnswer(nativelyProbe, false); throw new Error('Trial token not found'); }
      streamHeaders['x-trial-token'] = trialToken;
    } else {
      // Non-null: this `else` implies `e2eLocalToken` is falsy, and the guard above
      // (`if (!nativelyKey && !e2eLocalToken) throw`) already threw for a null key.
      streamHeaders['x-natively-key'] = nativelyKey!;
    }

    // Early-bail if the caller has already aborted (e.g., user superseded
    // the request before we even built the body). Saves an HTTP roundtrip.
    if (abortSignal?.aborted) { this.noteNativelyNoAnswer(nativelyProbe, false); return; }

    // Single controller for the entire stream lifetime. Both phases (connect
    // and read) honor it. We multiplex two abort sources into it:
    //   1. The 10s connect-phase timeout — cleared once headers arrive so the
    //      SSE read can run as long as needed (matches the prior behavior).
    //   2. The caller's user-cancel signal — when the renderer hits Escape or
    //      a newer chat supersedes this one, the fetch socket closes
    //      immediately, freeing the rate-limiter permit and provider quota.
    //      Without this, the prior implementation kept streaming tokens to
    //      nobody for ~10-60s, costing ~$0.045 per cancelled Pro request.
    // IMPORTANT: AbortSignal.timeout() applies to the ENTIRE request lifetime,
    // not just the connection phase — using it here would kill Flash mid-stream
    // at 10s. The AbortController + manual timer pattern correctly scopes the
    // connect timeout to the connect phase only.
    const streamController = new AbortController();
    let connectTimer: NodeJS.Timeout | null = setTimeout(
      () => streamController.abort(new Error(`Natively API connect timeout (${Math.round(effectiveConnectTimeoutMs / 1000)}s)`)),
      effectiveConnectTimeoutMs,
    );
    const onCallerAbort = () => {
      try { streamController.abort(abortSignal?.reason); } catch { /* already aborted */ }
    };
    abortSignal?.addEventListener('abort', onCallerAbort, { once: true });

    // Definite-assignment: `response` is always assigned before the `response.ok`
    // read below, via an invariant tsc cannot see.
    //   - attempt 0 cannot take the `signal.aborted` break: the caller-abort
    //     early-bail above returns, and there is no `await` between it and the
    //     loop, so the connect-timeout `setTimeout` cannot have fired yet.
    //   - attempts 1-2 are only reached from the DNS-retry path, which always
    //     leaves `lastErr` set, so `if (lastErr) throw lastErr` fires first.
    // NOTE: this invariant is fragile — introducing an `await` before the loop
    // would make the abort break reachable and `response.ok` would throw a
    // TypeError.
    let response!: Response;
    try {
      // Retry on transient DNS failures (ENOTFOUND / EAI_AGAIN).
      // Railway's 1s TTL means the OS resolver can return ENOTFOUND for 2-3s
      // during a resolver hiccup even when the server is alive. undici (Node's
      // built-in fetch) wraps the original error in err.cause, so check both.
      const isDnsError = (e: any) =>
        e?.code === 'ENOTFOUND' || e?.code === 'EAI_AGAIN' ||
        e?.cause?.code === 'ENOTFOUND' || e?.cause?.code === 'EAI_AGAIN';

      let lastErr: unknown;
      // The connect measurement is per-ATTEMPT, not since the loop began.
      // `streamStartedAt` is captured once above, so folding
      // `responseStartedAt - streamStartedAt` into the connect estimate would
      // charge a failed attempt-0 DNS lookup plus its backoff to the attempt
      // that actually succeeded — which is not "request start → response
      // headers" as the field claims, and pushes connect.maxMs toward its
      // ceiling on exactly the flaky resolvers the retry exists to survive.
      let attemptStartedAt = streamStartedAt;
      for (let attempt = 0; attempt < 3; attempt++) {
        if (streamController.signal.aborted) break;
        attemptStartedAt = nowMs();
        try {
          const serializedBody = JSON.stringify(body);
          if (!directMode) {
            require('./llm/providerPayloadCapture').captureProviderPayload({
              provider: 'natively_gateway',
              classification: 'exact_serialized_provider_payload',
              payload: body,
              serializedPayload: serializedBody,
            });
          }
          response = await fetch(endpointUrl, {
            method: 'POST',
            headers: streamHeaders,
            body: serializedBody,
            signal: streamController.signal,
          });
          responseStartedAt = nowMs();
          // The CONNECT phase, measured: request start → response headers. This
          // is the one provider path that exposes it; every other adapter hands
          // us a generator and nothing about the socket underneath, which is
          // why the adaptive connect timeout is deliberately narrow rather than
          // a number invented for all of them.
          try {
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            const { recordConnectLatency } = require('./llm/performance/wiring');
            recordConnectLatency({ llmHelper: this, ms: responseStartedAt - attemptStartedAt });
          } catch { /* measurement must never break a request */ }
          responseStatus = response.status;
          serverRequestId = response.headers.get('x-request-id');
          lastErr = undefined;
          break;
        } catch (fetchErr: any) {
          lastErr = fetchErr;
          if (!isDnsError(fetchErr) || attempt >= 2 || streamController.signal.aborted) {
            const durationMs = Math.round(nowMs() - streamStartedAt);
            console.error('[NativelyAPI] stream pre-response failure', {
              requestId,
              endpoint: endpointUrl,
              method: 'POST',
              stage: streamController.signal.aborted ? 'connect_timeout_or_abort' : 'pre_response',
              model: this.currentModelId,
              provider: 'natively',
              connectTimeoutMs: effectiveConnectTimeoutMs,
              durationMs,
              error: directMode ? '[omitted for Direct Assist]' : summarizeFetchError(fetchErr),
              aborted: streamController.signal.aborted,
              abortReason: directMode
                ? undefined
                : (streamController.signal as any).reason?.message ?? (streamController.signal as any).reason,
            });
            if (directMode) {
              if (abortSignal?.aborted) {
                throw new DirectAssistError('CANCELLED', 'The request was cancelled.');
              }
              if (streamController.signal.aborted) {
                throw new DirectAssistError('CONNECT_TIMEOUT', 'The selected provider timed out.', true);
              }
              throw new DirectAssistError('PROVIDER_ERROR', 'The selected provider could not start the stream.', true);
            }
            throw new Error(`Natively API stream request failed before response requestId=${requestId} endpoint=${endpointUrl} method=POST timeoutMs=${effectiveConnectTimeoutMs} durationMs=${durationMs} ${formatFetchError(fetchErr)}`);
          }
          console.warn(`[streamWithNatively] DNS failure req=${requestId} (${fetchErr.cause?.code ?? fetchErr.code}), retry ${attempt + 1}/2 in 500ms`);
          // Bank the retry for the profile. A provider that always succeeds on
          // attempt three looks perfect by its success rate and feels slow —
          // this counter is the only thing that makes that visible.
          try {
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            const { noteTransportRetry } = require('./llm/performance/recorder');
            const _pid = this.performanceIdentity(false);
            noteTransportRetry(_pid.providerId, _pid.modelId);
          } catch { /* a diagnostic counter must never break a retry */ }
          await new Promise<void>(r => setTimeout(r, 500));
        }
      }
      if (lastErr) {
        if (directMode) {
          throw new DirectAssistError('PROVIDER_ERROR', 'The selected provider could not start the stream.', true);
        }
        throw lastErr;
      }
    } finally {
      // Connection established (or failed) — stop the connect-phase timer.
      // The stream body will now be read without any timeout (until/unless
      // the caller's abortSignal fires, in which case fetch's reader throws).
      if (connectTimer) { clearTimeout(connectTimer); connectTimer = null; }
      // No response at all (cancelled, timed out, network): the request may
      // have reached the server, so a probe it held keeps the normal interval.
      if (!response) this.noteNativelyNoAnswer(nativelyProbe, true);
    }

    if (!response.ok) {
      abortSignal?.removeEventListener('abort', onCallerAbort);
      const errText = await response.text().catch(() => '');
      let errData: any = {};
      try { errData = errText ? JSON.parse(errText) : {}; } catch { errData = {}; }
      const planLimit = this.noteNativelyPlanLimit(response.status, response.headers, errData, nativelyKey === TRIAL_SENTINEL_KEY);
      console.error('[NativelyAPI] stream HTTP failure', {
        requestId,
        serverRequestId,
        endpoint: endpointUrl,
        method: 'POST',
        stage: 'http_status',
        status: response.status,
        statusText: directMode ? undefined : response.statusText,
        model: this.currentModelId,
        provider: 'natively',
        connectTimeoutMs: effectiveConnectTimeoutMs,
        durationMs: Math.round(nowMs() - streamStartedAt),
        responseBody: directMode ? '[omitted for Direct Assist]' : errText.slice(0, 1000),
      });
      if (directMode) {
        const error = new Error(`Natively API stream HTTP ${response.status}`) as Error & { status?: number };
        error.status = response.status;
        throw planLimit ? this.withNativelyLimit(error) : error;
      }
      throw new Error(`Natively API stream HTTP ${response.status} requestId=${requestId} serverRequestId=${serverRequestId || 'n/a'} endpoint=${endpointUrl}: ${errData.error || errText.slice(0, 300) || 'unknown'}`);
    }
    // Answered: an allowance block (a refused request, then an upgrade) is over.
    this.noteNativelyAnswered();

    if (!response.body) {
      abortSignal?.removeEventListener('abort', onCallerAbort);
      throw new Error(`Natively API stream missing response body requestId=${requestId} serverRequestId=${serverRequestId || 'n/a'} endpoint=${endpointUrl}`);
    }

    // Parse the SSE response body incrementally.
    // Protocol: each line starting with "data: " carries a JSON payload.
    //   data: {"delta":"token","model":"llama-3.3-70b"}
    //   data: [DONE]
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buf = '';

    try {
      outer: while (true) {
        // Cheap pre-read abort check — saves one round trip to the reader if
        // the caller cancelled while we were processing the previous chunk.
        if (abortSignal?.aborted) break outer;
        const { done, value } = await reader.read();
        if (done) break;

        buf += decoder.decode(value, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop()!;  // last line may be incomplete — carry it to next chunk

        for (const line of lines) {
          if (!line.startsWith('data: ')) continue;
          const payload = line.slice(6).trim();
          if (payload === '[DONE]') break outer;

          let chunk: any;
          try { chunk = JSON.parse(payload); } catch { continue; }

          if (chunk.model) {
            // Always update — a mid-stream cascade pivot (e.g. flash-lite →
            // flash → pro) is observable, not noise. The E2E harness reads
            // lastProviderModel to assert the real production model.
            const next = String(chunk.model);
            if (next !== providerModel) {
              providerModel = next;
              this.lastProviderModel = next;
            }
          }
          if (chunk.error) {
            console.error('[NativelyAPI] stream server error event', {
              requestId,
              serverRequestId,
              endpoint: endpointUrl,
              method: 'POST',
              stage: firstTokenAt ? 'during_stream' : 'before_first_token',
              status: responseStatus,
              model: this.currentModelId,
              provider: 'natively',
              serverModel: providerModel,
              connectTimeoutMs: effectiveConnectTimeoutMs,
              tfftMs: firstTokenAt ? Math.round(firstTokenAt - streamStartedAt) : null,
              durationMs: Math.round(nowMs() - streamStartedAt),
              error: directMode ? '[omitted for Direct Assist]' : chunk.error,
              message: directMode ? undefined : chunk.message,
            });
            if (directMode) {
              throw new DirectAssistError(
                'PROVIDER_ERROR',
                'The selected provider reported a streaming failure.',
                true,
              );
            }
            throw new Error(`Natively API stream server error requestId=${requestId} serverRequestId=${serverRequestId || 'n/a'} model=${providerModel || 'unknown'} error=${chunk.error}`);
          }
          if (typeof chunk.delta === 'string' && chunk.delta) {
            if (!firstTokenAt) firstTokenAt = nowMs();
            tokenCount++;
            charCount += chunk.delta.length;
            yield chunk.delta;
          }
        }
      }
    } catch (streamErr: any) {
      console.error('[NativelyAPI] stream read failure', {
        requestId,
        serverRequestId,
        endpoint: endpointUrl,
        method: 'POST',
        stage: firstTokenAt ? 'during_stream' : 'before_first_token',
        status: responseStatus,
        model: this.currentModelId,
        provider: 'natively',
        serverModel: providerModel,
        connectTimeoutMs: effectiveConnectTimeoutMs,
        tfftMs: firstTokenAt ? Math.round(firstTokenAt - streamStartedAt) : null,
        durationMs: Math.round(nowMs() - streamStartedAt),
        tokens: tokenCount,
        chars: charCount,
        error: directMode ? '[omitted for Direct Assist]' : summarizeFetchError(streamErr),
      });
      if (directMode) {
        if (streamErr instanceof DirectAssistError) throw streamErr;
        if (abortSignal?.aborted) {
          throw new DirectAssistError('CANCELLED', 'The request was cancelled.');
        }
        throw new DirectAssistError(
          'PROVIDER_ERROR',
          'The selected provider stream ended unexpectedly.',
          true,
        );
      }
      throw new Error(`Natively API stream failed during read requestId=${requestId} serverRequestId=${serverRequestId || 'n/a'} stage=${firstTokenAt ? 'during_stream' : 'before_first_token'} model=${providerModel || 'unknown'} ${formatFetchError(streamErr)}`);
    } finally {
      const totalMs = Math.max(1, nowMs() - streamStartedAt);
      if (tokenCount > 0) {
        console.log('[NativelyAPI] stream completed', {
          requestId,
          serverRequestId,
          endpoint: endpointUrl,
          method: 'POST',
          status: responseStatus,
          model: this.currentModelId,
          provider: 'natively',
          serverModel: providerModel,
          fallbackUsed: false,
          connectTimeoutMs: effectiveConnectTimeoutMs,
          responseHeaderMs: responseStartedAt ? Math.round(responseStartedAt - streamStartedAt) : null,
          tfftMs: firstTokenAt ? Math.round(firstTokenAt - streamStartedAt) : null,
          totalStreamMs: Math.round(totalMs),
          tokens: tokenCount,
          chars: charCount,
          tokensPerSec: Number((tokenCount / (totalMs / 1000)).toFixed(2)),
        });
      }
      // Always release the connection AND drop the caller-abort listener so
      // we don't leak DOM event subscriptions on long-lived AbortSignals
      // (e.g., the IPC handler's per-stream controller is short-lived, but a
      // future caller might reuse a single signal across many calls).
      // reader.cancel() returns a Promise: when the stream was torn down by an
      // abort (streamFallbackEngine's finally calls ctrl.abort() on every exit
      // path), it REJECTS with that AbortError. A sync try/catch cannot catch
      // that, so the rejection reached process.on('unhandledRejection') in
      // main.ts — and five of those inside 60s trip the crash-loop guard and
      // terminate the app. Switching AI actions quickly (Ctrl+1 then Ctrl+2 …)
      // aborts one stream per switch, so this was reachable in normal use.
      // Same idiom as CodexCliService/OllamaBootstrap.
      try { reader.cancel().catch(() => { /* already torn down */ }); } catch { }
      abortSignal?.removeEventListener('abort', onCallerAbort);
    }
  }

  /**
   * Stream response from Groq
   */
  /**
   * Stream response from Groq.
   *
   * PREFIX CACHING: pass `systemPrompt` SEPARATELY (not concatenated into
   * `userMessage`) so Groq's prefix cache hits across turns. See generateWithGroq
   * for the full rationale. The single-arg form is retained for legacy callers.
   */
  private async * streamWithGroq(userMessage: string, modelId: string = GROQ_MODEL, systemPrompt?: string, abortSignal?: AbortSignal, strictModel = false): AsyncGenerator<string, void, unknown> {
    if (this.isLocalOnlyMode) throw new Error("Cloud providers disabled in local-only mode");
    if (!this.groqClient) throw new Error("Groq client not initialized");
    this.assertOutboundScopes('groq', userMessage);

    await this.rateLimiters.groq.acquire();

    const messages: any[] = [];
    if (systemPrompt) {
      // CACHE-CACHEABLE PREFIX: must be byte-identical across turns.
      messages.push({ role: "system", content: systemPrompt });
    }
    messages.push({ role: "user", content: userMessage });

    if (abortSignal?.aborted) return;
    const request = {
      model: modelId,
      messages,
      stream: true as const,
      temperature: INTERACTIVE_TEMPERATURE,
      seed: interactiveSeedFor('groq', [modelId, systemPrompt, userMessage]), // Groq honors seed for near-deterministic output
      max_tokens: 8192,
    };
    require('./llm/providerPayloadCapture').captureProviderPayload({
      provider: 'groq', classification: 'sdk_request_object_before_serialization', payload: request,
    });
    const stream = await this.createGroqCompletion(request, { signal: abortSignal, strictModel });

    try {
      for await (const chunk of stream) {
        if (abortSignal?.aborted) return;
        const content = chunk.choices[0]?.delta?.content;
        if (content) {
          yield content;
        }
      }
    } finally {
      if (abortSignal?.aborted && typeof (stream as any).abort === 'function') (stream as any).abort();
    }
  }

  /**
   * Stream multimodal (image + text) response from Groq using Llama 4 Scout as a last resort
   */
  private async * streamWithGroqMultimodal(userMessage: string, imagePaths: string[], systemPrompt?: string, abortSignal?: AbortSignal, modelId: string = GROQ_VISION_MODEL): AsyncGenerator<string, void, unknown> {
    if (this.isLocalOnlyMode) throw new Error("Cloud providers disabled in local-only mode");
    if (!this.groqClient) throw new Error("Groq client not initialized");
    this.assertOutboundScopes('groq', userMessage, imagePaths);

    await this.rateLimiters.groq.acquire();

    const messages: any[] = [];
    if (systemPrompt) {
      messages.push({ role: "system", content: systemPrompt });
    }

    const contentParts: any[] = [{ type: "text", text: userMessage }];
    for (const p of imagePaths.slice(0, GROQ_VISION_MAX_IMAGES)) {
      if (fs.existsSync(p)) {
        // Process image: resize to max 1536px + JPEG 80% to stay within Groq's request size limit
        const { mimeType, data } = await this.processImage(p);
        contentParts.push({ type: "image_url", image_url: { url: `data:${mimeType};base64,${data}` } });
      }
    }
    messages.push({ role: "user", content: contentParts });

    if (abortSignal?.aborted) return;
    const stream = await this.groqClient.chat.completions.create({
      model: modelId,
      messages,
      stream: true,
      max_tokens: 8192,
      temperature: 1,
      top_p: 1,
      stop: null,
      // Same as the non-streaming vision call above: qwen3.8-27b thinks out loud
      // into delta.content, and this is the LATENCY-CRITICAL path (every
      // screenshot turn). Applied here rather than via createGroqCompletion
      // because that ladder's fallback rung is text-only.
      ...groqReasoningParams(GROQ_VISION_MODEL),
    }, { signal: abortSignal });

    try {
      for await (const chunk of stream) {
        if (abortSignal?.aborted) return;
        const content = chunk.choices[0]?.delta?.content;
        if (content) {
          yield content;
        }
      }
    } finally {
      if (abortSignal?.aborted && typeof (stream as any).abort === 'function') (stream as any).abort();
    }
  }

  /**
   * Stream response from OpenAI with proper system/user message separation.
   *
   * PREFIX CACHING: OpenAI auto-caches based on the leading bytes of the
   * messages array (no opt-in needed). The static system prompt sits in the
   * `system` role and the user message follows — same shape across turns, so
   * the cache hits naturally. Do NOT inline per-request data into the system
   * string above the static body, or the cache prefix will be invalidated.
   */
  private async * streamWithOpenai(userMessage: string, systemPrompt?: string, modelId?: string, abortSignal?: AbortSignal): AsyncGenerator<string, void, unknown> {
    if (this.isLocalOnlyMode) throw new Error("Cloud providers disabled in local-only mode");
    if (!this.openaiClient) throw new Error("OpenAI client not initialized");
    this.assertOutboundScopes('openai', userMessage);

    await this.rateLimiters.openai.acquire();

    // Use explicit override, then currentModelId if it's an OpenAI model, else baseline constant
    const model = modelId || (this.isOpenAiModel(this.cloudSelectionId()) ? this.cloudSelectionId() : OPENAI_MODEL);

    const messages: any[] = [];
    if (systemPrompt) {
      messages.push({ role: "system", content: systemPrompt });
    }
    messages.push({ role: "user", content: userMessage });

    const cacheKey = this.getOpenAiPromptCacheKey(systemPrompt);
    if (abortSignal?.aborted) return;
    const request = {
      model,
      messages,
      stream: true as const,
      // OPENAI_NO_SAMPLING_PARAMS — do NOT add temperature/seed/top_p here. gpt-5/o-series
      // reasoning models (incl. default gpt-5.4) 400 on non-default sampling; use API default
      // for ALL OpenAI models. Steer via reasoning_effort only. Guarded by OpenAiNoSamplingParams.test.mjs.
      max_completion_tokens: model.toLowerCase().includes('claude') ? this.getClaudeMaxOutput(model) : getOpenAiMaxOutput(model, MAX_OUTPUT_TOKENS),
      ...openaiReasoningParam(model), // minimal reasoning for gpt-5/o-series (fast TTFT)
      ...(cacheKey ? { prompt_cache_key: cacheKey } : {}),
    };
    require('./llm/providerPayloadCapture').captureProviderPayload({
      provider: 'openai', classification: 'sdk_request_object_before_serialization', payload: request,
    });
    const stream = await this.openaiClient.chat.completions.create(request, { signal: abortSignal, ...sdkRetryOptions(abortSignal) });

    try {
      for await (const chunk of stream) {
        if (abortSignal?.aborted) return;
        const content = chunk.choices[0]?.delta?.content;
        if (content) {
          yield content;
        }
      }
    } finally {
      if (abortSignal?.aborted && typeof (stream as any).abort === 'function') (stream as any).abort();
    }
  }

  /**
   * Stream response from Claude with proper system/user message separation
   */
  private async * streamWithClaude(userMessage: string, systemPrompt?: string, modelId?: string, abortSignal?: AbortSignal): AsyncGenerator<string, void, unknown> {
    if (this.isLocalOnlyMode) throw new Error("Cloud providers disabled in local-only mode");
    if (!this.claudeClient) throw new Error("Claude client not initialized");
    this.assertOutboundScopes('claude', userMessage);

    await this.rateLimiters.claude.acquire();

    // Use explicit override, then currentModelId if it's a Claude model, else baseline constant
    const model = modelId || (this.isClaudeModel(this.cloudSelectionId()) ? this.cloudSelectionId() : CLAUDE_MODEL);

    if (abortSignal?.aborted) return;
    const request = {
      model,
      max_tokens: this.getClaudeMaxOutput(model),
      // Claude has no seed param; low temp is the determinism lever — on the
      // models that still take it. Opus 4.7+ and the Claude 5 families 400 on
      // any temperature (claudeAcceptsSamplingParams), so it is left off there.
      ...(claudeAcceptsSamplingParams(model) ? { temperature: INTERACTIVE_TEMPERATURE } : {}),
      // Thinking off up front, for low TTFT, in the form this model accepts —
      // Opus 5.5, Sonnet 5.5 and Fable 400 on `disabled` (claudeThinkingParam).
      // The cast: the installed SDK's types predate `between_tools`.
      ...(claudeThinkingParam(model) as { thinking?: { type: 'disabled' } }),
      // Where thinking can't be turned off, low effort keeps it short (claudeLowLatencyEffort).
      ...claudeLowLatencyEffort(model),
      // CACHE BOUNDARY: system blocks are static; dynamic content lives in `messages` only.
      ...(systemPrompt ? { system: this.buildClaudeSystemBlocks(systemPrompt, model) } : {}),
      messages: [{ role: "user" as const, content: userMessage }],
    };
    require('./llm/providerPayloadCapture').captureProviderPayload({
      provider: 'claude', classification: 'sdk_request_object_before_serialization', payload: request,
    });
    // No SDK-internal retries when the fallback engine owns this call (F-LAT-10).
    const stream = this.claudeClient.messages.stream(request, sdkRetryOptions(abortSignal));
    const onAbort = () => { try { stream.abort(); } catch {} };
    abortSignal?.addEventListener('abort', onAbort, { once: true });
    let stopReason: string | null | undefined;
    let sawText = false;
    try {
      for await (const event of stream) {
        if (abortSignal?.aborted) return;
        if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
          if (event.delta.text) sawText = true;
          yield event.delta.text;
        } else if (event.type === 'message_delta') {
          stopReason = (event.delta as any)?.stop_reason;
        }
      }
    } finally {
      abortSignal?.removeEventListener('abort', onAbort);
    }
    // The stream has ended, so this resolves at once with the accumulated message.
    await stream.finalMessage().then((m: any) => this.logClaudeUsage('stream', model, m), (): void => {});
    // A decline arrives as stop_reason "refusal", often before any text; the text
    // cascade logged that empty stream as a success. Thrown before any text, the
    // rotation tries the next provider; thrown after text, the cascade ends the
    // turn as incomplete (provider_died_post_commit) and does not re-answer.
    if (stopReason === 'refusal' || (stopReason === 'max_tokens' && !sawText)) {
      throw Object.assign(new Error(`Claude (${model}) ended with stop_reason ${stopReason}`), { claudeStopReason: stopReason });
    }
  }

  /**
   * Stream response from DeepSeek (OpenAI-compatible). Carries images when the
   * caller passes them (2026-10-01); the callers decide which model may get one.
   */
  private async * streamWithDeepseek(userMessage: string, systemPrompt?: string, modelId?: string, abortSignal?: AbortSignal, imagePaths?: string[]): AsyncGenerator<string, void, unknown> {
    if (this.isLocalOnlyMode) throw new Error("Cloud providers disabled in local-only mode");
    if (!this.deepseekClient) throw new Error("DeepSeek client not initialized");
    // The image paths go to the scope guard too (2026-10-01): it used to be
    // handed the text alone, because this adapter never carried an image.
    this.assertOutboundScopes('deepseek', userMessage, imagePaths);

    await this.rateLimiters.deepseek.acquire();

    const model = deepseekWireModel(modelId || (this.isDeepseekModel(this.cloudSelectionId()) ? this.cloudSelectionId() : DEEPSEEK_MODEL));

    const messages: any[] = [];
    if (systemPrompt) messages.push({ role: "system", content: systemPrompt });
    // Images as OpenAI `image_url` parts, the format DeepSeek Flash read live
    // (2026-10-01). This adapter attaches them for whichever model it is given:
    // WHO may be sent one is decided above it (the vision resolver), because
    // deepseek-v4-pro answers HTTP 200 without seeing the image.
    if (imagePaths?.length) {
      messages.push({ role: "user", content: [{ type: "text", text: userMessage }, ...await this.buildOpenAiImageParts(imagePaths)] });
    } else {
      messages.push({ role: "user", content: userMessage });
    }

    if (abortSignal?.aborted) return;
    let stream;
    try {
      stream = await this.deepseekClient.chat.completions.create({
        model,
        messages,
        stream: true,
        temperature: INTERACTIVE_TEMPERATURE,
        seed: interactiveSeedFor('deepseek', [model, systemPrompt, userMessage, (imagePaths ?? []).join('|')]), // DeepSeek is OpenAI-compatible and honors seed
        max_tokens: this.getDeepseekMaxOutput(model),
        ...DEEPSEEK_NO_THINKING, // else the first token waits out the default reasoning
      }, { signal: abortSignal, ...sdkRetryOptions(abortSignal) });
    } catch (err: any) {
      // Hard-trip on billing/quota/auth failures so we don't burn 3 chain rotations
      // re-attempting a 402 every few seconds. Mirrors Gemini's markRateCooled for
      // permanent key errors but uses a per-process boolean (cheap, no IPC, no DB
      // write — survives until the user restarts the app or re-enters a key).
      if (isPermanentKeyError(err)) {
        this.deepseekPermanentlyDead = true;
        console.warn(`[LLMHelper] ⛔ DeepSeek permanently disabled for this session: ${err?.status ?? ''} ${err?.message ?? err}`);
      }
      throw err;
    }

    try {
      for await (const chunk of stream) {
        if (abortSignal?.aborted) return;
        const content = chunk.choices[0]?.delta?.content;
        if (content) yield content;
      }
    } finally {
      if (abortSignal?.aborted && typeof (stream as any).abort === 'function') (stream as any).abort();
    }
  }

  /**
   * Stream a response from a LiteLLM proxy (OpenAI-compatible). Mirrors the
   * DeepSeek streaming path: scope-gated, rate-limited, abort-aware. Images are
   * forwarded when present and the upstream model decides vision support.
   */
  private async * streamWithLiteLLM(userMessage: string, systemPrompt?: string, imagePaths?: string[], abortSignal?: AbortSignal, modelId?: string): AsyncGenerator<string, void, unknown> {
    if (this.isLocalOnlyMode) throw new Error("Cloud providers disabled in local-only mode");
    if (!this.litellmClient) throw new Error("LiteLLM client not initialized");
    this.assertOutboundScopes('litellm', userMessage, imagePaths);

    await this.rateLimiters.litellm.acquire();

    const litellmModel = (modelId || this.currentModelId).replace('litellm/', '');
    const messages: any[] = [];
    if (systemPrompt) messages.push({ role: "system", content: systemPrompt });
    if (imagePaths?.length) {
      const content: any[] = [{ type: "text", text: userMessage }, ...await this.buildOpenAiImageParts(imagePaths)];
      messages.push({ role: "user", content });
    } else {
      messages.push({ role: "user", content: userMessage });
    }

    const maxTokens = await this.resolveLitellmMaxTokens(litellmModel);
    if (abortSignal?.aborted) return;
    const request = {
      model: litellmModel,
      messages,
      stream: true as const,
      max_tokens: maxTokens,
    };
    require('./llm/providerPayloadCapture').captureProviderPayload({
      provider: 'litellm', classification: 'sdk_request_object_before_serialization', payload: request,
    });
    const stream = await this.litellmClient.chat.completions.create(request, { signal: abortSignal, ...sdkRetryOptions(abortSignal) });

    try {
      for await (const chunk of stream) {
        if (abortSignal?.aborted) return;
        const content = chunk.choices[0]?.delta?.content;
        if (content) yield content;
      }
    } finally {
      if (abortSignal?.aborted && typeof (stream as any).abort === 'function') (stream as any).abort();
    }
  }

  private async * streamWithNinerouter(userMessage: string, systemPrompt?: string, imagePaths?: string[], abortSignal?: AbortSignal, modelId?: string): AsyncGenerator<string, void, unknown> {
    if (this.isLocalOnlyMode) throw new Error("Cloud providers disabled in local-only mode");
    if (!this.ninerouterClient) throw new Error("9Router client not initialized");
    this.assertOutboundScopes('ninerouter', userMessage, imagePaths);

    await this.rateLimiters.ninerouter.acquire();

    const ninerouterModel = this.ninerouterWireModel(modelId || this.currentModelId);
    const messages: any[] = [];
    if (systemPrompt) messages.push({ role: "system", content: systemPrompt });
    if (imagePaths?.length) {
      const content: any[] = [{ type: "text", text: userMessage }, ...await this.buildOpenAiImageParts(imagePaths)];
      messages.push({ role: "user", content });
    } else {
      messages.push({ role: "user", content: userMessage });
    }

    const maxTokens = await this.resolveNinerouterMaxTokens(ninerouterModel);
    if (abortSignal?.aborted) return;
    const request = {
      model: ninerouterModel,
      messages,
      stream: true as const,
      max_tokens: maxTokens,
      ...this.ninerouterThinkingParam(),
    };
    require('./llm/providerPayloadCapture').captureProviderPayload({
      provider: 'ninerouter', classification: 'sdk_request_object_before_serialization', payload: request,
    });
    // An IIFE rather than a pre-declared `let`: annotating the stream's type
    // would need `typeof this.…`, which is not legal in a type position, and
    // widening it to `any` loses the `stream: true` overload's iterability.
    const stream = await (async () => {
      try {
        return await this.ninerouterClient!.chat.completions.create(request, { signal: abortSignal, ...sdkRetryOptions(abortSignal) });
      } catch (e: any) {
        // Rewrite before it leaves the adapter. 9Router relays its upstream's
        // status, so the raw text is a nested JSON blob naming a provider the
        // user has never heard of — and the right REMEDY differs per status in
        // ways that CONFLICT (429 means retry, 410 means never retry, 401 means
        // open a dashboard). See ninerouterErrors.ts for the measured spread.
        throw Object.assign(new Error(describeNinerouterFailure(e, ninerouterModel)), {
          status: e?.status, provider: 'ninerouter', cause: e,
        });
      }
    })();

    let emitted = false;
    try {
      for await (const chunk of stream) {
        if (abortSignal?.aborted) return;
        const content = chunk.choices[0]?.delta?.content;
        if (content) { emitted = true; yield content; }
      }
    } catch (e: any) {
      if (abortSignal?.aborted) return;
      throw Object.assign(new Error(describeNinerouterFailure(e, ninerouterModel)), {
        status: e?.status, provider: 'ninerouter', cause: e,
      });
    } finally {
      if (abortSignal?.aborted && typeof (stream as any).abort === 'function') (stream as any).abort();
    }

    // HTTP 200, a well-formed stream, and no content at all — measured on
    // MiniMax-M3 and gemma-4-31b-it, which stream reasoning only. Nothing
    // rejects, so without this the turn ends with an empty answer bubble and no
    // indication that anything failed.
    if (!emitted && !abortSignal?.aborted) {
      throw Object.assign(new Error(describeNinerouterFailure(new Error(NINEROUTER_EMPTY_ANSWER), ninerouterModel)), {
        provider: 'ninerouter',
      });
    }
  }

  private async * streamWithNvidiaNim(userMessage: string, systemPrompt?: string, imagePaths?: string[], abortSignal?: AbortSignal, modelId?: string): AsyncGenerator<string, void, unknown> {
    if (this.isLocalOnlyMode) throw new Error('Cloud providers disabled in local-only mode');
    if (!this.nvidiaNimClient) throw new Error('NVIDIA NIM client not initialized');
    this.assertOutboundScopes('nvidia_nim', userMessage, imagePaths);
    await this.rateLimiters.nvidia_nim.acquire();
    const model = (modelId || this.currentModelId).replace('nvidia_nim/', '');
    const messages: any[] = [];
    if (systemPrompt) messages.push({ role: 'system', content: systemPrompt });
    if (imagePaths?.length) {
      const content: any[] = [{ type: 'text', text: userMessage }, ...await this.buildOpenAiImageParts(imagePaths)];
      messages.push({ role: 'user', content });
    } else messages.push({ role: 'user', content: userMessage });
    const stream = await this.createNvidiaNimCompletion({ model, messages, stream: true }, { signal: abortSignal, ...sdkRetryOptions(abortSignal) });
    try { for await (const chunk of stream) { if (abortSignal?.aborted) return; const content = chunk.choices[0]?.delta?.content; if (content) yield content; } }
    finally { if (abortSignal?.aborted && typeof (stream as any).abort === 'function') (stream as any).abort(); }
  }

  private async * streamWithOpenRouter(userMessage: string, systemPrompt?: string, imagePaths?: string[], abortSignal?: AbortSignal, modelId?: string): AsyncGenerator<string, void, unknown> {
    if (this.isLocalOnlyMode) throw new Error('Cloud providers disabled in local-only mode');
    const client = this.openrouterClient;
    if (!client) throw new Error('OpenRouter client not initialized');
    this.assertOutboundScopes('openrouter', userMessage, imagePaths);
    await this.rateLimiters.openrouter.acquire();
    const model = this.openrouterWireModel(modelId || this.currentModelId);
    const messages = await this.buildOpenRouterMessages(userMessage, systemPrompt, imagePaths);
    if (abortSignal?.aborted) return;
    const stream = await client.chat.completions.create({ model, messages, stream: true }, { signal: abortSignal, ...sdkRetryOptions(abortSignal) }) as any;
    try {
      for await (const chunk of stream) {
        if (abortSignal?.aborted) return;
        // BEFORE reading the delta: a chunk can carry an error and an empty
        // delta at once, and yielding "" first would hide it.
        this.assertNoOpenRouterStreamError(chunk, model);
        const content = chunk.choices?.[0]?.delta?.content;
        if (content) yield content;
      }
    }
    finally { if (abortSignal?.aborted && typeof (stream as any).abort === 'function') (stream as any).abort(); }
  }

  /**
   * Stream multimodal (image + text) response from OpenAI with system/user separation
   */
  private async * streamWithOpenaiMultimodal(userMessage: string, imagePaths: string[], systemPrompt?: string, modelId?: string, abortSignal?: AbortSignal): AsyncGenerator<string, void, unknown> {
    if (this.isLocalOnlyMode) throw new Error("Cloud providers disabled in local-only mode");
    if (!this.openaiClient) throw new Error("OpenAI client not initialized");
    this.assertOutboundScopes('openai', userMessage, imagePaths);

    await this.rateLimiters.openai.acquire();

    // Use explicit override, then currentModelId if it's an OpenAI model, else baseline constant
    const model = modelId || (this.isOpenAiModel(this.cloudSelectionId()) ? this.cloudSelectionId() : OPENAI_MODEL);

    const messages: any[] = [];
    if (systemPrompt) {
      messages.push({ role: "system", content: systemPrompt });
    }

    const contentParts: any[] = [{ type: "text", text: userMessage }];
    for (const p of imagePaths) {
      if (fs.existsSync(p)) {
        const { mimeType, data } = await this.processImage(p);
        contentParts.push({ type: "image_url", image_url: { url: `data:${mimeType};base64,${data}` } });
      }
    }
    messages.push({ role: "user", content: contentParts });

    const cacheKey = this.getOpenAiPromptCacheKey(systemPrompt);
    if (abortSignal?.aborted) return;
    const stream = await this.openaiClient.chat.completions.create({
      model,
      messages,
      stream: true,
      // OPENAI_NO_SAMPLING_PARAMS — do NOT add temperature/seed/top_p here (gpt-5/o-series 400 on them).
      max_completion_tokens: model.toLowerCase().includes('claude') ? this.getClaudeMaxOutput(model) : getOpenAiMaxOutput(model, MAX_OUTPUT_TOKENS),
      ...openaiReasoningParam(model), // minimal reasoning for gpt-5/o-series (fast TTFT)
      ...(cacheKey ? { prompt_cache_key: cacheKey } : {}),
    }, { signal: abortSignal });

    try {
      for await (const chunk of stream) {
        if (abortSignal?.aborted) return;
        const content = chunk.choices[0]?.delta?.content;
        if (content) {
          yield content;
        }
      }
    } finally {
      if (abortSignal?.aborted && typeof (stream as any).abort === 'function') (stream as any).abort();
    }
  }

  /**
   * Stream multimodal (image + text) response from Claude with system/user separation
   */
  private async * streamWithClaudeMultimodal(userMessage: string, imagePaths: string[], systemPrompt?: string, modelId?: string, abortSignal?: AbortSignal): AsyncGenerator<string, void, unknown> {
    if (this.isLocalOnlyMode) throw new Error("Cloud providers disabled in local-only mode");
    if (!this.claudeClient) throw new Error("Claude client not initialized");
    this.assertOutboundScopes('claude', userMessage, imagePaths);

    await this.rateLimiters.claude.acquire();

    // Use explicit override, then currentModelId if it's a Claude model, else baseline constant
    const model = modelId || (this.isClaudeModel(this.cloudSelectionId()) ? this.cloudSelectionId() : CLAUDE_MODEL);

    const imageContentParts: any[] = [];
    for (const p of imagePaths) {
      if (fs.existsSync(p)) {
        const { mimeType, data } = await this.processImage(p);
        imageContentParts.push({
          type: "image",
          source: {
            type: "base64",
            media_type: mimeType as 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp',
            data,
          }
        });
      }
    }

    if (abortSignal?.aborted) return;
    const request = {
      model,
      max_tokens: this.getClaudeMaxOutput(model),
      // Thinking off up front, for low TTFT, in the form this model accepts —
      // Opus 5.5, Sonnet 5.5 and Fable 400 on `disabled` (claudeThinkingParam).
      // The cast: the installed SDK's types predate `between_tools`.
      ...(claudeThinkingParam(model) as { thinking?: { type: 'disabled' } }),
      // Where thinking can't be turned off, low effort keeps it short (claudeLowLatencyEffort).
      ...claudeLowLatencyEffort(model),
      // CACHE BOUNDARY: system blocks are static; image bytes + user text stay in `messages`.
      ...(systemPrompt ? { system: this.buildClaudeSystemBlocks(systemPrompt, model) } : {}),
      messages: [{
        role: "user" as const,
        content: [
          ...imageContentParts,
          { type: "text" as const, text: userMessage }
        ]
      }],
    };
    require('./llm/providerPayloadCapture').captureProviderPayload({
      provider: 'claude', classification: 'sdk_request_object_before_serialization', payload: request,
    });
    const stream = this.claudeClient.messages.stream(request);
    const onAbort = () => { try { stream.abort(); } catch {} };
    abortSignal?.addEventListener('abort', onAbort, { once: true });
    let stopReason: string | null | undefined;
    let sawText = false;
    try {
      for await (const event of stream) {
        if (abortSignal?.aborted) return;
        if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
          if (event.delta.text) sawText = true;
          yield event.delta.text;
        } else if (event.type === 'message_delta') {
          stopReason = (event.delta as any)?.stop_reason;
        }
      }
    } finally {
      abortSignal?.removeEventListener('abort', onAbort);
    }
    // The stream has ended, so this resolves at once with the accumulated message.
    await stream.finalMessage().then((m: any) => this.logClaudeUsage('stream', model, m), (): void => {});
    // A decline arrives as stop_reason "refusal", often before any text; the text
    // cascade logged that empty stream as a success. Thrown before any text, the
    // rotation tries the next provider; thrown after text, the cascade ends the
    // turn as incomplete (provider_died_post_commit) and does not re-answer.
    if (stopReason === 'refusal' || (stopReason === 'max_tokens' && !sawText)) {
      throw Object.assign(new Error(`Claude (${model}) ended with stop_reason ${stopReason}`), { claudeStopReason: stopReason });
    }
  }

  /**
   * Stream response from a specific Gemini model.
   *
   * CACHING:
   * 1. When `systemInstruction` is large enough (≥ ~1024 tokens), we attempt
   *    to create or reuse a server-side explicit cache via `caches.create`
   *    and pass `config.cachedContent` instead of `systemInstruction`. This
   *    bills cached-token rates on every reuse.
   * 2. On any cache failure (too small, model incompatible, expired name,
   *    transient API error) we fall back to passing `systemInstruction`
   *    directly. The implicit cache on Gemini 2.0+/3.x still gives us a
   *    cheaper second-and-subsequent call.
   * 3. The legacy single-string form (`fullMessage` containing "system\n\nuser")
   *    is supported when `systemInstruction` is omitted, for callers that
   *    haven't migrated. Static content leads that string so implicit caching
   *    still applies.
   */
  private async * streamWithGeminiModel(fullMessage: string, model: string, imagePaths?: string[], systemInstruction?: string, abortSignal?: AbortSignal, thinkingBudget: number = INTERACTIVE_THINKING_BUDGET): AsyncGenerator<string, void, unknown> {
    if (this.isLocalOnlyMode) throw new Error("Cloud providers disabled in local-only mode");
    if (!this.client) throw new Error("Gemini client not initialized");
    this.assertOutboundScopes('gemini', fullMessage, imagePaths);

    await this.rateLimiters.gemini.acquire();
    if (abortSignal?.aborted) return;

    const contents: any[] = [{ text: fullMessage }];
    if (imagePaths?.length) {
      for (const p of imagePaths) {
        if (fs.existsSync(p)) {
          const { mimeType, data } = await this.processImage(p);
          contents.push({
            inlineData: {
              mimeType,
              data,
            }
          });
        }
      }
    }

    // Gated stage timing (MEASURE_LATENCY=true) — isolates the cache-create
    // round-trip and provider TTFT, the prime suspects for slow first token.
    const _gt0 = Date.now();
    const _gmeasure = (() => { try { return process.env.MEASURE_LATENCY === 'true' || process.env.PI_LATENCY_TRACE === 'true'; } catch { return false; } })();

    // CACHE BOUNDARY: static system content lives in `config.cachedContent`
    // (or `config.systemInstruction` on fallback); dynamic content stays in `contents`.
    //
    // LATENCY (perf fix): use the NON-BLOCKING cache resolve. A cache HIT returns
    // the name synchronously; a MISS returns null instantly and warms the cache
    // in the BACKGROUND for the next request. This moves the multi-second
    // `caches.create` round-trip OFF the first-token path — measured at 2.4s of
    // dead time before any token when create ran inline. On a miss this request
    // streams immediately with `systemInstruction` (implicit caching still helps).
    const cacheName = systemInstruction
      ? this.geminiPromptCache.getCachedOrWarmInBackground(this.client, model, systemInstruction)
      : null;
    if (_gmeasure) console.log(`[Gemini.stream] +${Date.now() - _gt0}ms  cache resolve done (cacheHit=${Boolean(cacheName)}, sysPrompt=${systemInstruction?.length ?? 0}c, model=${model})`);

    // Once per request (buildConfig runs again on a cache miss retry, which must
    // not count as a repeat of the prompt).
    const requestSeed = interactiveSeedFor('gemini', [model, systemInstruction, fullMessage, (imagePaths ?? []).join('|')]);
    const buildConfig = (useCacheName: string | null) => ({
      maxOutputTokens: MAX_OUTPUT_TOKENS,
      temperature: INTERACTIVE_TEMPERATURE,
      seed: requestSeed, // Gemini v1alpha honors seed in generationConfig
      // Per-request thinking config (doc-correct 3.x thinkingLevel): 'minimal'
      // (off, fast) for budget≤0, 'low' for Pro (which can't disable), or an
      // explicit numeric budget when a caller passes a positive one. Threaded
      // budget comes from the caller; model picks the level/floor.
      thinkingConfig: buildThinkingConfig(model, thinkingBudget),
      // Propagate the caller's AbortSignal into the SDK so cancelling a stream
      // (supersession or gemini-chat-stream-stop) aborts the client-side HTTP
      // request and rejects the in-flight iterator immediately — instead of us
      // continuing to pull/process tokens we'll never use. @google/genai reads
      // config.abortSignal and wires it to the underlying fetch. NOTE: per the SDK
      // (genai.d.ts), abortSignal is CLIENT-ONLY — it does NOT cancel generation
      // server-side and usage may still be billed. The win here is freeing the
      // local connection + stopping downstream token work on cancel (audit finding #4).
      ...(abortSignal ? { abortSignal } : {}),
      ...(useCacheName
        ? { cachedContent: useCacheName }
        : systemInstruction
          ? { systemInstruction: { parts: [{ text: systemInstruction }] } }
          : {}),
    });

    // Now that the AbortSignal is wired into the SDK (config.abortSignal), an
    // abort no longer just stops us pulling tokens — the SDK rejects the in-flight
    // request/iterator with an abort error. Treat that as a CLEAN stop (return),
    // exactly as the old generator-boundary `if (aborted) return` checks did, so a
    // cancelled stream never surfaces as a user-visible error. Non-abort errors
    // still propagate unchanged.
    const isAbortError = (e: any): boolean =>
      Boolean(abortSignal?.aborted) ||
      e?.name === 'AbortError' ||
      /\baborted?\b/i.test(String(e?.message || ''));

    let streamResult: any;
    try {
      const request = { model, contents, config: buildConfig(cacheName) };
      require('./llm/providerPayloadCapture').captureProviderPayload({
        provider: 'gemini', classification: 'sdk_request_object_before_serialization', payload: request,
      });
      streamResult = await this.client.models.generateContentStream(request);
    } catch (err: any) {
      if (isAbortError(err)) return;
      // The cache may have expired between getOrCreate() and this call. If we
      // see a cache-related error, drop the entry and retry with systemInstruction.
      const msg = String(err?.message || err);
      if (cacheName && /cached?[\s_]?content|not\s*found|expired/i.test(msg)) {
        console.warn(`[LLMHelper] Gemini cachedContent ${cacheName} stale (${msg}); retrying with systemInstruction`);
        this.geminiPromptCache.invalidate(cacheName);
        try {
          const retryRequest = { model, contents, config: buildConfig(null) };
          require('./llm/providerPayloadCapture').captureProviderPayload({
            provider: 'gemini', classification: 'sdk_request_object_before_serialization', payload: retryRequest,
          });
          streamResult = await this.client.models.generateContentStream(retryRequest);
        } catch (retryErr: any) {
          if (isAbortError(retryErr)) return;
          throw retryErr;
        }
      } else {
        throw err;
      }
    }

    // @ts-ignore
    const stream = streamResult.stream || streamResult;

    let _firstChunk = true;
    let _chunksYielded = 0;
    try {
      for await (const chunk of stream) {
        if (abortSignal?.aborted) return;
        if (_firstChunk) {
          _firstChunk = false;
          if (_gmeasure) console.log(`[Gemini.stream] +${Date.now() - _gt0}ms  FIRST TOKEN from provider (this is the provider TTFT — prefill of the system prompt)`);
        }
        let chunkText = "";
        if (typeof chunk.text === 'function') {
          chunkText = chunk.text();
        } else if (typeof chunk.text === 'string') {
          chunkText = chunk.text;
        } else if (chunk.candidates?.[0]?.content?.parts?.[0]?.text) {
          chunkText = chunk.candidates[0].content.parts[0].text;
        }
        if (chunkText) {
          _chunksYielded += 1;
          yield chunkText;
        }
      }
    } catch (streamErr: any) {
      // A mid-stream abort now rejects the SDK iterator; swallow it as a clean
      // stop (same observable behavior as the pre-signal boundary `return`).
      if (isAbortError(streamErr)) return;
      // The SDK's "Incomplete JSON segment at the end" / "terminated": the
      // response stopped partway. Its own words were reaching the user
      // verbatim; see geminiStreamCut.ts.
      if (isGeminiSdkStreamCut(streamErr)) {
        console.warn(`[LLMHelper] Gemini stream cut partway (model=${model}, chunks=${_chunksYielded})`);
        throw new GeminiStreamCutError();
      }
      throw streamErr;
    }
  }

  /**
   * Serial Gemini cascade for the live interactive text path. The full ladder is
   * flash-lite → flash → pro (cheapest/fastest first). The user's explicitly
   * selected Gemini model is honored as the STARTING rung, and the cascade falls
   * FORWARD (toward more capable models) from there:
   *   - flash-lite selected (the default) → flash-lite → flash → pro
   *   - flash selected                    → flash → pro
   *   - pro selected                      → pro only
   *   - another Gemini model (e.g. gemini-3.5-flash-lite)
   *                                       → that model → flash-lite → flash → pro
   *   - a non-Gemini selection that fell through to Gemini
   *                                       → full ladder (flash-lite → flash → pro)
   * Falling forward (never down to a weaker model than the user chose) keeps the
   * selector meaningful while still providing a fallback if the chosen tier fails.
   *
   * There is NO tail-latency hedge (no parallel racing). Delegates to the
   * commit-point-safe streaming fallback engine (textStreamFallback /
   * visionStreamFallback): a provider that stalls or errors BEFORE its first
   * token fails over to the next; once a provider yields its first token it is
   * committed and never switched mid-stream, so the cascade can never emit
   * duplicated output.
   *
   * Note: `orderTextByHealth` may reorder the active rungs by measured TTFT once
   * the EWMA warms, but cold / equal-health the strict order holds. The same
   * `thinkingBudget` is forwarded to all rungs — `buildThinkingConfig` (inside
   * streamWithGeminiModel) applies the correct per-model level (flash-lite/flash
   * → minimal at budget≤0, pro → forced 'low').
   */
  private async * streamGeminiTextCascade(fullMessage: string, imagePaths: string[] | undefined, systemInstruction: string | undefined, abortSignal: AbortSignal | undefined, thinkingBudget: number = INTERACTIVE_THINKING_BUDGET): AsyncGenerator<string, void, unknown> {
    if (!this.client) throw new Error("Gemini client not initialized");

    // Full ladder, cheapest → most capable. priority encodes the ladder order.
    // Each rung carries its OWN first-token budget (GEMINI_TEXT_TTFT_MS).
    const ladder: TextStreamProvider[] = [
      { id: 'gemini_flash_lite', name: 'Gemini Flash-Lite', isLocal: false, priority: 0, ttftTimeoutMs: GEMINI_TEXT_TTFT_MS.flashLite,
        open: (sig) => this.streamWithGeminiModel(fullMessage, GEMINI_FLASH_LITE_MODEL, imagePaths, systemInstruction, sig, thinkingBudget) },
      { id: 'gemini_flash', name: 'Gemini Flash', isLocal: false, priority: 1, ttftTimeoutMs: GEMINI_TEXT_TTFT_MS.flash,
        open: (sig) => this.streamWithGeminiModel(fullMessage, GEMINI_FLASH_MODEL, imagePaths, systemInstruction, sig, thinkingBudget) },
      { id: 'gemini_pro', name: 'Gemini Pro', isLocal: false, priority: 2, ttftTimeoutMs: GEMINI_TEXT_TTFT_MS.pro,
        open: (sig) => this.streamWithGeminiModel(fullMessage, GEMINI_PRO_MODEL, imagePaths, systemInstruction, sig, thinkingBudget) },
    ];

    // Honor the selected Gemini model as the starting rung; fall forward only.
    // Non-Gemini selections (fell through to Gemini) and flash-lite start at 0.
    const startIndex =
      this.currentModelId === GEMINI_PRO_MODEL ? 2 :
      this.currentModelId === GEMINI_FLASH_MODEL ? 1 :
      0;
    // A Gemini model OUTSIDE the three fixed rungs (2026-11-29): it was
    // silently dropped and the answer came from gemini-3.1-flash-lite, so a
    // user who picked gemini-3.5-flash-lite in the selector never got it on
    // this path. It now answers first, with the full ladder behind it.
    const selectedGemini = this.currentModelId;
    const selectedRung: TextStreamProvider | null =
      selectedGemini
        && selectedGemini !== GEMINI_FLASH_LITE_MODEL
        && selectedGemini !== GEMINI_FLASH_MODEL
        && selectedGemini !== GEMINI_PRO_MODEL
        && this.resolveFastModelFamily(selectedGemini) === 'gemini'
        ? {
            id: `gemini_selected:${selectedGemini}`,
            name: `Gemini (${selectedGemini})`,
            isLocal: false,
            priority: -1,
            // Not flash-lite's 2.5 s even for a "lite" pick. Measured
            // 2026-11-29, 25 calls each, the app's 23k-char system prompt and
            // thinking config: gemini-3.5-flash-lite first word p50 3.2 s,
            // max 4.1 s, 25/25 over 2.5 s, 0/25 over 5 s (it thinks at LOW;
            // 3.1-flash-lite at MINIMAL is p50 1.1 s). Pro keeps Pro's.
            ttftTimeoutMs: /pro/i.test(selectedGemini) ? GEMINI_TEXT_TTFT_MS.pro : GEMINI_TEXT_TTFT_MS.flash,
            open: (sig) => this.streamWithGeminiModel(fullMessage, selectedGemini, imagePaths, systemInstruction, sig, thinkingBudget),
          }
        : null;
    const providers = selectedRung ? [selectedRung, ...ladder] : ladder.slice(startIndex);

    // All rungs share ONE Gemini API key. A permanent key-level failure (expired
    // / invalid key, no credits, billing, 401/403) on one rung means every other
    // rung fails identically — so abort the whole Gemini cascade immediately and
    // let the caller fall through to a DIFFERENT provider, instead of burning
    // latency on two more doomed calls. Transient errors (429 rate, 503 overload,
    // timeout, 5xx) still walk lite→flash→pro normally.
    // rethrowAfterCommit: the caller's `geminiYielded` branch turns a rung that
    // dies mid-answer into the truncation marker; the engine's default silent
    // return never reached it (forensics 2026-11-13, F-ACC-01).
    const cfg: VisionFallbackConfig = { ...DEFAULT_TEXT_FALLBACK_CONFIG, stopChainOnError: isPermanentKeyError, rethrowAfterCommit: true };

    const now = Date.now();
    const healthOrdered = orderTextByHealth(providers, this.textHealth, now);
    // The user's pick stays first while it is healthy: health ordering puts a
    // faster measured rung ahead, which would hand the answer back to
    // flash-lite once its TTFT is known. Only an open breaker moves it back.
    const ordered = selectedRung && (this.textHealth.get(selectedRung.id)?.openUntil ?? 0) <= now
      ? [selectedRung, ...healthOrdered.filter((p) => p !== selectedRung)]
      : healthOrdered;
    try {
      yield* runStreamingTextFallback(ordered, this.textHealth, cfg, {}, abortSignal);
    } catch (e) {
      // A caller cancel mid-answer ends quietly, as it did before the flag:
      // the engine now rethrows the aborted read, and the caller's catch
      // rethrows any error under an aborted signal.
      if (abortSignal?.aborted) return;
      throw e;
    }
  }

  // --- OLLAMA STREAMING (uses /api/chat with proper messages array) ---
  private async * streamWithOllama(message: string, context?: string, systemPrompt: string = TINY_SYSTEM_PROMPT, imagePaths?: string[], abortSignal?: AbortSignal, modelOverride?: string, strictErrors = false): AsyncGenerator<string, void, unknown> {
    // When a screenshot is attached and the primary model is text-only, the
    // caller passes the resolved vision-capable model here so the image is
    // actually understood instead of silently dropped.
    this.cancelOllamaRecordFor(abortSignal);
    const ollamaModel = modelOverride || this.ollamaModel;
    let userContent = context ? `CONTEXT:\n${context}\n\nUSER:\n${message}` : message;
    // Per-request hard guard: trim userContent (never systemPrompt) until total
    // fits the window requested below as num_ctx (ollamaRequestContext).
    const ollamaNumCtx = ollamaRequestContext(ollamaModel);
    {
      const maxCtx = ollamaNumCtx;
      const total = estimateTokens(systemPrompt) + estimateTokens(userContent) + 2000;
      if (total > maxCtx) {
        console.warn('[Ollama] context overflow', { model: ollamaModel, total, max: maxCtx });
        userContent = trimUserContentToFit(userContent, userContentRoomChars(maxCtx, systemPrompt));
      }
    }

    let images: string[] | undefined;
    if (imagePaths?.length) {
      const encoded: string[] = [];
      for (const p of imagePaths) {
        try {
          const data = await fs.promises.readFile(p);
          encoded.push(data.toString("base64"));
        } catch (e) {
          if (strictErrors) {
            throw new DirectAssistError('INVALID_ATTACHMENT', 'The image attachment could not be read.');
          }
          console.warn("[LLMHelper] streamWithOllama: failed to read image, skipping:", p, e);
        }
      }
      if (encoded.length) images = encoded;
    }

    // CACHE ORDERING INVARIANT (Ollama KV-prefix reuse): static system prompt
    // leads as messages[0]; ALL per-request content (context, transcript, user
    // question) stays in the trailing user message. Ollama reuses the KV cache
    // for the longest byte-stable prefix — putting per-request data in the
    // system message would bust prefix reuse every turn. See prewarmPromptCache.
    const userMessage: any = { role: 'user', content: userContent };
    if (images) userMessage.images = images;

    const messages = [
      { role: 'system', content: systemPrompt },
      userMessage,
    ];

    console.log(`[LLMHelper] Ollama stream → model=${ollamaModel} sysLen=${systemPrompt.length} userLen=${userContent.length} images=${images?.length ?? 0}`);

    const decoder = new TextDecoder();
    let buffer = '';
    try {
      const streamBody: any = {
        model: ollamaModel,
        messages,
        stream: true,
        // Keep the model resident between turns so we don't re-pay the cold-load
        // tax (8-12s for a 7-9B model) on every request after a pause. Pinned to
        // "-1" once prewarm has warmed it; see ollamaKeepAlive.
        keep_alive: this.ollamaKeepAlive,
        options: {
          temperature: getModelCapabilities(ollamaModel, true).tier === 'local-small' ? 0.2 : 0.7,
          top_p: getModelCapabilities(ollamaModel, true).tier === 'local-small' ? 0.8 : undefined,
          // Uncapped for ALL Ollama models (sub-7B through 70B+). The previous cap was
          // the user-reported truncation cause: a 180-token cap silently chopped
          // every 7B coder's multi-function answer, and even a 800-token cap is
          // wrong for a 70B model that legitimately needs 3000+ tokens for a
          // system-design answer. Ollama stops on EOS by default; the existing
          // inter-token stall guard (LIVE_INTER_TOKEN_STALL_MS = 8s in
          // liveDeadlines.ts) still aborts a genuinely hung stream, and the
          // 120s hard ceiling on the fetch aborts a runaway generation loop.
          //
          // Escape hatch: set OLLAMA_MAX_OUTPUT_TOKENS in the environment to
          // re-enable a client-side cap (useful for power users with custom
          // Modelfiles or those running tiny models that need bounding).
          num_predict: process.env.OLLAMA_MAX_OUTPUT_TOKENS
            ? Number(process.env.OLLAMA_MAX_OUTPUT_TOKENS)
            : undefined,
          // The window the prompt was trimmed to. Without it Ollama uses its
          // 4096-token default and drops the start of a longer prompt (the
          // system prompt) silently. The prewarm goes through here too, so the
          // model is loaded once at this size, not reloaded on the first turn.
          num_ctx: ollamaNumCtx,
        }
      };
      if (this.isThinkingModel(ollamaModel)) streamBody.think = false;
      // Combine the 120s hard ceiling with the caller's user-cancel signal.
      // AbortSignal.any() returns a signal aborted as soon as ANY of its
      // inputs abort, so the caller can cancel an Ollama generation that's
      // taking too long (or just navigate away mid-stream) without waiting
      // for the 2-minute timeout.
      const ollamaSignal = abortSignal
        ? AbortSignal.any([AbortSignal.timeout(120_000), abortSignal])
        : AbortSignal.timeout(120_000);
      const serializedBody = JSON.stringify(streamBody);
      require('./llm/providerPayloadCapture').captureProviderPayload({
        provider: 'ollama',
        classification: 'exact_serialized_provider_payload',
        payload: streamBody,
        serializedPayload: serializedBody,
      });
      const response = await fetch(`${this.ollamaUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: serializedBody,
        signal: ollamaSignal,
      });

      if (!response.ok) {
        const txt = await response.text().catch(() => '');
        throw new Error(`Ollama /api/chat ${response.status}: ${txt.slice(0, 200)}`);
      }
      if (!response.body) throw new Error("No response body from Ollama");

      // @ts-ignore
      for await (const chunk of response.body) {
        // Caller-cancel check between chunks. AbortSignal.any() above already
        // closes the socket, but the for-await loop may have one buffered
        // chunk in flight; bail here to avoid yielding tokens past the cancel.
        if (abortSignal?.aborted) return;
        buffer += decoder.decode(chunk, { stream: true });
        let nl: number;
        while ((nl = buffer.indexOf('\n')) !== -1) {
          const line = buffer.slice(0, nl).trim();
          buffer = buffer.slice(nl + 1);
          if (!line) continue;
          try {
            const json = JSON.parse(line);
            const piece = json?.message?.content;
            if (piece) yield piece;
            if (json?.done) return;
          } catch {
            // ignore partial json
          }
        }
      }
      const tail = (buffer + decoder.decode()).trim();
      if (tail) {
        try {
          const json = JSON.parse(tail);
          const piece = json?.message?.content;
          if (piece) yield piece;
        } catch {
          // ignore
        }
      }
    } catch (e: any) {
      if (strictErrors) throw e;
      console.error('[LLMHelper] Ollama streaming failed:', e?.message || e);
      yield `Error: Failed to stream from Ollama (${e?.message || 'unknown'}).`;
    }
  }

  /** One-shot, abort-aware raw cURL adapter for Direct Assist. */
  private async *streamWithDirectCurl(
    provider: CurlProvider,
    userMessage: string,
    systemPrompt: string,
    imagePaths: string[],
    abortSignal?: AbortSignal,
  ): AsyncGenerator<string, void, unknown> {
    if (customProviderIsLocal(provider)) {
      if (this.isProviderDisabled('custom') || this.isProviderDisabled(provider.id)) {
        throw new ProviderDisabledError(provider.id);
      }
    } else {
      this.assertOutboundScopes('custom_curl', userMessage, imagePaths);
    }
    if (abortSignal?.aborted) return;

    // @ts-ignore third-party parser has no useful declaration for its result
    const curlConfig = curl2Json(provider.curlCommand);
    let base64Image = '';
    const imagePath = imagePaths[0];
    if (imagePath) {
      try {
        base64Image = (await fs.promises.readFile(imagePath)).toString('base64');
      } catch {
        throw new DirectAssistError('INVALID_ATTACHMENT', 'The image attachment could not be read.');
      }
    }

    const fullPrompt = systemPrompt ? `${systemPrompt}\n\n${userMessage}` : userMessage;
    const variables = {
      TEXT: JSON.stringify(fullPrompt).slice(1, -1),
      IMAGE_BASE64: base64Image,
    };
    // applyCurlVariables, not three raw deepVariableReplacer calls. This
    // function arrived with the main merge still calling the older helper,
    // which this branch had already replaced — it no longer exists, so TS7
    // failed the electron typecheck on both platforms. The replacement is also
    // stricter: it percent-encodes the URL (an unencoded &, # or space in a
    // substituted value rewrites the request shape) and strips control
    // characters from header values.
    const { url, headers, data: substituted } = applyCurlVariables(curlConfig, variables);
    let data = substituted;
    if (base64Image && imagePath) data = injectImageIntoMessages(data, base64Image, imagePath);

    // The metadata-host guard, NOT validateUrlForSsrf — the same policy the
    // other two custom-provider transports use.
    //
    // This function already branches on customProviderIsLocal(provider) a few
    // lines above, so it knows the endpoint can be on this machine. It then ran
    // the full range check, which rejects loopback and RFC-1918 — so a Direct
    // Assist provider pointed at Ollama on 127.0.0.1 was refused with "The
    // custom provider URL was blocked by network safety policy." by the same
    // function that had just classified it as local. Verified at runtime before
    // this change, and again after.
    //
    // blockedInfrastructureHost keeps the part that matters: cloud and
    // container metadata hosts stay refused (169.254/16,
    // metadata.google.internal, fd00:ec2::254 — checked directly against both
    // guards, they block the identical set).
    const blockedHost = blockedInfrastructureHost(url);
    if (blockedHost) {
      throw new DirectAssistError('INVALID_REQUEST', `The custom provider endpoint was refused: ${blockedHost}`);
    }

    const response = await axios({
      method: curlConfig.method || 'POST',
      url,
      headers,
      data,
      timeout: 60_000,
      signal: abortSignal,
      // The initial URL is validated immediately above. Refuse redirects so
      // Axios cannot resend Direct Assist data to an unvalidated destination.
      maxRedirects: 0,
    });
    if (abortSignal?.aborted) return;

    const answer = provider.responsePath
      ? getByPath(response.data, provider.responsePath)
      : response.data;
    if (typeof answer === 'string') {
      yield answer;
      return;
    }
    if (answer !== undefined) yield JSON.stringify(answer);
  }

  // --- CUSTOM PROVIDER STREAMING ---
  private async * streamWithCustom(message: string, context?: string, imagePaths?: string[], systemPrompt: string = UNIVERSAL_SYSTEM_PROMPT, abortSignal?: AbortSignal, providerOverride?: CustomProvider, strictErrors = false, bypassCloudDataScopes = false): AsyncGenerator<string, void, unknown> {
    // Direct Assist passes an immutable provider snapshot. Legacy callers omit
    // it and retain the active-provider behaviour.
    const selectedCustomProvider = providerOverride || this.customProvider;
    if (!selectedCustomProvider) {
      if (strictErrors) throw new Error('Custom provider not configured');
      return;
    }
    // We reuse the executeCustomProvider logic but we need it to stream.
    // If the user provided a curl command, it might support streaming (SSE) or not.
    // If we execute it via Child Process, we can read stdout stream.

    // 1. Prepare command with variables
    // Re-use logic from executeCustomProvider to replace variables
    // But we can't easily reuse the function since it awaits the whole fetch.
    // So we'll implement a simplified streaming version using our existing variable replacer and node-fetch.

    if (bypassCloudDataScopes) {
      if (this.isProviderDisabled('custom') || this.isProviderDisabled(selectedCustomProvider.id)) {
        throw new ProviderDisabledError(selectedCustomProvider.id);
      }
    } else {
      this.assertOutboundScopes('custom_provider', message, imagePaths);
    }

    const curlCommand = selectedCustomProvider.curlCommand;
    const requestConfig = curl2Json(curlCommand);

    let base64Image = "";
    // Tracks the ENCODED file, not the original: the optimizer turns a .png
    // screenshot into JPEG and the declared mime type is derived from this
    // path, so pointing it at imagePaths[0] declares a mime that contradicts
    // the bytes. Assigned from sourcePath below and re-pointed at
    // optimized.path when the optimizer runs.
    let preparedImagePath: string | undefined;
    if (imagePaths?.length) {
      const sourcePath = imagePaths[0];
      // Raw fallback bytes retain the source file's MIME/extension. Successful
      // optimization replaces this with ImageOptimizer's MIME-correct temp
      // path (balanced commonly converts PNG to .jpg).
      preparedImagePath = sourcePath;
      try {
        // 2026-07-19: same image-size fix as executeCustomProvider (see that
        // method for the full rationale). Optimize before base64-encoding so the
        // wire payload stays under the 10 MB Anthropic per-image limit.
        // Use the first image for custom providers (they typically only support one).
        const optimized = await getImageOptimizer().optimize(sourcePath, {
          profile: this.imageProfileFor('balanced', 0),
          provider: 'custom',
          cacheKey: sourcePath,
        });
        base64Image = await getImageOptimizer().getBase64(optimized);
        preparedImagePath = optimized.path;
      } catch (e) {
        if (!strictErrors) {
          console.warn(
            "[LLMHelper] streamWithCustom: image optimization failed, falling back to raw read:",
            e,
          );
        }
        try {
          const data = await fs.promises.readFile(sourcePath);
          base64Image = data.toString("base64");
          preparedImagePath = sourcePath;
        } catch (e2) {
          if (strictErrors) {
            throw new DirectAssistError('INVALID_ATTACHMENT', 'The image attachment could not be read.');
          }
          /* keep empty for legacy callers */
        }
      }
    }

    const combinedMessage = context ? `${context}\n\n${message}` : message;
    const directCustomMode = strictErrors && Boolean(providerOverride);
    const templateUsesSystemPrompt = /\{\{\s*SYSTEM_PROMPT\s*\}\}/i.test(curlCommand);
    // Many saved custom templates expose only {{TEXT}}/{{PROMPT}}. Legacy
    // callers keep their byte-for-byte variable contract, while Direct folds
    // its short system contract into those generic fields only when the
    // template has no separate system slot.
    const genericPromptValue = directCustomMode && systemPrompt && !templateUsesSystemPrompt
      ? `${systemPrompt}\n\n${combinedMessage}`
      : combinedMessage;

    const variables = {
      TEXT: genericPromptValue,
      PROMPT: genericPromptValue,
      SYSTEM_PROMPT: systemPrompt,
      USER_MESSAGE: message,
      CONTEXT: context || "",
      IMAGE_BASE64: base64Image,
    };

    // One helper for all three executors: the body keeps the raw values it
    // needs, while the URL is percent-encoded and header values have control
    // characters stripped. See applyCurlVariables.
    const { url, headers, data: _sub } = applyCurlVariables(requestConfig, variables);
    let body = _sub;

    // Auto-upgrade last user message to multimodal content array when an image is present.
    // No-op for non-OpenAI formats and templates already containing a proper image_url part.
    // preparedImagePath — not imagePaths[0] — so the declared mime matches the bytes.
    if (base64Image && preparedImagePath) {
      body = injectImageIntoMessages(body, base64Image, preparedImagePath);
    }

    // ONE check, not two. An earlier resolution of this merge ran
    // validateUrlForSsrf here as well, on the stated reasoning that it "rejects
    // file:/data:/javascript: and malformed URLs" and that "neither blocks
    // loopback or private ranges". That was simply wrong: it rejects loopback,
    // link-local, RFC-1918 and IPv6 ULA too, and a custom provider pointed at
    // Ollama on 127.0.0.1 is the ordinary case, not an attack.
    //
    // blockedInfrastructureHost is the guard that belongs here: cloud and
    // container metadata hosts (the whole 169.254/16, metadata.google.internal,
    // fd00:ec2::254) stay refused, and a local endpoint keeps working. Thrown
    // rather than yielded, so the fallback chain classifies it as a provider
    // failure instead of printing an error where the model's reply belongs.
    {
      const blocked = blockedInfrastructureHost(url);
      if (blocked) throw new Error(`Custom provider endpoint refused: ${blocked}`);
    }

    const streamAbort = new AbortController();
    // 30s predates Direct Assist (v2.2.0) and is the right generous default
    // for the legacy/general-purpose callers of this function. Direct Assist
    // callers get the SAME per-path budget streamWithNatively already uses
    // (DIRECT_ASSIST_CONNECT_TIMEOUT_MS/VISION_CONNECT_TIMEOUT_MS, LLMHelper.ts
    // ~195-196) instead of always waiting the vision-sized window on a plain
    // text turn — a stalled custom text endpoint now fails over in ~15s per
    // attempt instead of ~30s.
    const customConnectTimeoutMs = strictErrors
      ? (imagePaths?.length ? DIRECT_ASSIST_VISION_CONNECT_TIMEOUT_MS : DIRECT_ASSIST_CONNECT_TIMEOUT_MS)
      : 30_000;
    const streamTimeout = setTimeout(() => streamAbort.abort(), customConnectTimeoutMs);
    // Forward the caller's user-cancel signal into the same controller so
    // the fetch socket closes immediately on supersession, freeing the
    // custom provider's quota and any rate-limiter slot.
    const onCallerAbort = () => {
      try { streamAbort.abort(abortSignal?.reason); } catch { /* already aborted */ }
    };
    abortSignal?.addEventListener('abort', onCallerAbort, { once: true });
    if (abortSignal?.aborted) {
      clearTimeout(streamTimeout);
      return;
    }
    // The connect phase of the USER-ENDPOINT route — the one route whose
    // deadlines actually adapt, so the one where a measured handshake is worth
    // most. Same measurement streamWithNatively takes: request issued → response
    // headers. (For an SSE response that is also the first body byte, so Phase
    // 6's "first byte" and this are the same instant; TTFT, measured by the
    // deadline driver, is the first PARSED event and is a separate number.)
    const customConnectStartedAt = Date.now();
    try {
      const response = await fetch(url, {
        method: requestConfig.method || 'POST',
        headers: headers,
        body: JSON.stringify(body),
        signal: streamAbort.signal,
        // WHATWG fetch follows redirects by default and can replay this body
        // and its credentials to a destination that never passed provider
        // selection or network-safety checks. Treat every redirect as an HTTP
        // error instead of following it.
        redirect: 'manual',
      });
      clearTimeout(streamTimeout);
      try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { recordConnectLatency } = require('./llm/performance/wiring');
        recordConnectLatency({ llmHelper: this, ms: Date.now() - customConnectStartedAt });
      } catch { /* measurement must never break a request */ }

      if (!response.ok) {
        // strictErrors callers keep main's exact early throw, message shape and
        // all, so nothing that already depends on it changes. Everything below
        // is the NON-strict path, which used to yield the error as if it were an
        // answer.
        if (strictErrors) {
          const error = new Error(`Custom Provider returned HTTP ${response.status}`) as Error & { status?: number };
          error.status = response.status;
          throw error;
        }
        // Keep the structured status log AND throw. The log is the operator's
        // only breadcrumb when a chain silently falls back to another provider,
        // and SensitiveLogRedaction pins this exact line as the redaction-safe
        // shape (status only, never a body snippet).
        console.error('[LLMHelper] Custom Provider stream HTTP error', { status: response.status });
        // THROW, never yield. Yielding made a provider failure indistinguishable
        // from an answer: every consumer of this generator decides "did the
        // provider work?" by whether a non-empty first chunk arrived, so a 500
        // was a successful commit. Measured against a local 500 —
        //   [Vision] committed to Custom (OpenRouter) (attempt 1/1, ttft=11ms)
        // — the healthy fallback rung behind it was never invoked, the provider
        // was marked healthy, and the user's answer was the literal string
        // "Error: Custom Provider returned HTTP 500".
        //
        // Message shape matches executeCustomProvider's ("Custom Provider HTTP
        // <status>"), which is what the non-streaming twin has always thrown, so
        // both chains' classifiers bucket the two identically.
        throw Object.assign(
          new Error(`Custom Provider HTTP ${response.status}`),
          { status: response.status },
        );
      }

      if (!response.body) return;

      // Collect all chunks to handle both SSE streaming and non-SSE JSON responses
      let fullBody = "";
      let yieldedAny = false;
      const streamDecoder = new TextDecoder();
      let lineBuffer = "";
      // Every parseStreamLine call passes the configured responsePath. This
      // helper arrived with the main merge and omitted it, which put a whole
      // non-streaming JSON body back on the raw-JSON path: such a body is ONE
      // complete object on ONE line, so it lands here rather than in the
      // !yieldedAny fallback, and without the path the user saw
      // `{"data":{"answer":"..."}}` instead of the answer.
      //
      // Safe to pass unconditionally: parseStreamLine ignores it for `data: `
      // SSE frames, which are deltas a whole-body path cannot address, and
      // applies it only to a complete JSON object.
      const parseCompleteChunkFrame = (): { complete: boolean; item: string | null } => {
        const trimmed = lineBuffer.trim();
        if (!trimmed) return { complete: false, item: null };
        if (trimmed.startsWith('data: ')) {
          const payload = trimmed.slice(6).trim();
          if (payload === '[DONE]') return { complete: true, item: null };
          try {
            JSON.parse(payload);
            return { complete: true, item: this.parseStreamLine(trimmed, this.customProvider?.responsePath) };
          } catch {
            return { complete: false, item: null };
          }
        }
        if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
          try {
            JSON.parse(trimmed);
            return { complete: true, item: this.parseStreamLine(trimmed, this.customProvider?.responsePath) };
          } catch {
            return { complete: false, item: null };
          }
        }
        return { complete: false, item: null };
      };

      // @ts-ignore
      for await (const chunk of response.body) {
        // Per-chunk caller-cancel check (the abort above already closed the
        // socket, but a buffered chunk could still be in the iterator).
        if (abortSignal?.aborted) return;
        const text = streamDecoder.decode(chunk, { stream: true });
        fullBody += text;
        lineBuffer += text;
        const lines = lineBuffer.split('\n');
        lineBuffer = lines.pop() ?? "";
        for (const line of lines) {
          if (line.trim().length === 0) continue;

          const items = this.parseStreamLine(line, this.customProvider?.responsePath);
          if (items) {
            yield items;
            yieldedAny = true;
          }
        }
        // Some legacy custom endpoints use each HTTP chunk as the frame and
        // omit newlines. Consume a syntactically-complete JSON/SSE frame now;
        // otherwise retain it as a fragmented line for the next chunk.
        const chunkFrame = parseCompleteChunkFrame();
        if (chunkFrame.complete) {
          lineBuffer = "";
          if (chunkFrame.item) {
            yield chunkFrame.item;
            yieldedAny = true;
          }
        }
      }

      // Flush a split UTF-8 code point and the final non-newline-terminated
      // SSE/JSON line. This keeps legacy extraction semantics while preventing
      // a valid delta split across TCP chunks from disappearing.
      const decoderTail = streamDecoder.decode();
      fullBody += decoderTail;
      lineBuffer += decoderTail;
      if (lineBuffer.trim().length > 0) {
        const item = this.parseStreamLine(lineBuffer, this.customProvider?.responsePath);
        if (item) {
          yield item;
          yieldedAny = true;
        }
      }

      // If no SSE content was yielded, try parsing the full body as JSON
      // This handles non-streaming responses (e.g. Ollama with stream: false)
      // But skip if it looks like SSE data (starts with "data: ")
      if (!yieldedAny && fullBody.trim().length > 0 && !fullBody.trim().startsWith("data: ")) {
        try {
          const data = JSON.parse(fullBody);
          // Whole-body branch only. parseStreamLine deliberately keeps using the
          // shape heuristics: a responsePath aimed at a complete response body
          // does not resolve against an SSE delta chunk.
          const extracted = this.extractCustomAnswer(data, this.customProvider?.responsePath);
          if (extracted) yield extracted;
        } catch {
          // Not JSON, yield raw text if it's not looking like garbage
          if (fullBody.length < 5000) yield fullBody.trim();
        }
      }

    } catch (e) {
      clearTimeout(streamTimeout);
      // A CALLER-INITIATED abort is not a provider error and must not produce
      // content. The fetch above rejects with AbortError the moment the caller
      // cancels, and yielding here made that rejection look like a first token:
      // in natively_debug (3).log the live deadline aborted the turn at 13.00s,
      // this catch yielded 35 non-empty characters, and the vision chain
      // committed to a stream the consumer had already stopped reading.
      // The per-chunk `if (abortSignal?.aborted) return` above already applies
      // this rule to the success path; the error path simply never learned it.
      if (abortSignal?.aborted) return;
      if (strictErrors) {
        // Disambiguate OUR OWN internal stall guard (streamAbort, 30s above)
        // from a genuine provider failure before it reaches
        // normalizeDirectAssistError — that classifier maps every AbortError
        // to CANCELLED, and streamAbort fires with no distinguishing info of
        // its own, so a provider that connects and then goes silent was
        // reported as if the request had been cancelled instead of timing
        // out. The caller's own abortSignal was just checked above and is
        // NOT aborted, so any abort observed here can only be streamAbort's,
        // exactly like streamWithNatively's connect-timeout branch above.
        if (streamAbort.signal.aborted) {
          throw new DirectAssistError('CONNECT_TIMEOUT', 'The selected provider timed out.', true);
        }
        throw e;
      }
      console.error("Custom streaming failed", e);
      // Same rule as the HTTP branch above: a failure must reach the caller AS a
      // failure. The user-facing sentence this used to yield now lives at the
      // one call site that is genuinely terminal (the `2a. CustomProvider`
      // branch of _streamChatInner), where "there is no provider after this"
      // is actually known. Here, it is not.
      throw e instanceof Error ? e : new Error(String(e));
    } finally {
      // Always drop the listener so we don't leak a subscription on a
      // long-lived AbortSignal shared across many calls.
      abortSignal?.removeEventListener('abort', onCallerAbort);
    }
  }

  private parseStreamLine(line: string, responsePath?: string): string | null {
    const trimmed = line.trim();
    if (!trimmed) return null;

    // 1. Handle SSE (data: ...)
    //    NO responsePath here on purpose: an SSE frame is a DELTA, and a path
    //    written for a complete response body ("data.answer") does not address
    //    one. Shape detection is the right tool for a delta.
    if (trimmed.startsWith("data: ")) {
      if (trimmed === "data: [DONE]") return null;
      try {
        const json = JSON.parse(trimmed.substring(6));
        return this.extractFromCommonFormats(json);
      } catch {
        return null;
      }
    }

    // 2. Handle raw JSON chunks (Ollama/Generic).
    //    This branch also swallows a WHOLE non-streaming JSON body — a custom
    //    endpoint that ignores `stream` and answers in one shot lands here, not
    //    in the `!yieldedAny` fallback below, because one complete object
    //    arrives as one line. That is why the configured responsePath has to be
    //    honored here too; applying it only to the fallback left every
    //    non-streaming custom provider still showing raw JSON.
    //    A miss degrades to shape detection, quietly (a JSONL stream misses on
    //    every line by design).
    if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
      try {
        const json = JSON.parse(trimmed);
        return this.extractCustomAnswer(json, responsePath, false);
      } catch {
        return null;
      }
    }

    return null;
  }

  private delay(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  /**
   * Release a pinned Ollama model from RAM and reset the session keep-alive to its
   * default. Called when the user switches the active provider AWAY from Ollama, so
   * a prior prewarm's keep_alive:-1 pin doesn't strand the model's weights (GBs) in
   * memory for a provider we're no longer using. Best-effort and fully swallowed —
   * a failed unload (e.g. Ollama already stopped) must never block a model switch.
   * `keep_alive: 0` tells Ollama to unload the model immediately after this no-op
   * request. Captures the model name up front so a concurrent switch can't unload
   * the wrong one.
   */
  private releaseOllamaPin(modelToUnload: string): void {
    const wasPinned = this.ollamaKeepAlive === -1;
    this.ollamaKeepAlive = "30m";
    if (!wasPinned || !modelToUnload) return;
    // Fire-and-forget: don't make the synchronous switch path await a network call.
    void fetch(`${this.ollamaUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: modelToUnload, messages: [], keep_alive: 0 }),
      signal: AbortSignal.timeout(5_000),
    }).then(() => {
      console.log(`[LLMHelper] Released Ollama pin: ${modelToUnload} unloaded from memory`);
    }).catch(() => { /* unload is best-effort */ });
  }

  public isUsingOllama(): boolean {
    return this.useOllama;
  }

  /**
   * Codex CLI is a LOCAL subprocess transport (child_process.spawn → stdin) that
   * cold-loads the model before emitting the first `agent_message.delta` event —
   * the same latency profile as Ollama. The live-deadline contract treats Ollama
   * as local (30s first-useful) but had no codex equivalent, so a cold codex
   * call was raced against the 7s cloud cap and aborted to the canned fallback
   * ("Let me come back to that in just a moment."). Mirrors isUsingOllama().
   */
  public isUsingCodexCli(): boolean {
    // With Fast Response answering a text turn on a Background Model or an Auto
    // candidate, the turn is a Codex turn only when that pick IS Codex. A
    // screenshot turn with a non-Codex pick moves from the 30s local budget to
    // the 20s vision budget every non-Codex user has — measured vision tail 11.6s.
    const pick = this.fastPickForTextTurn();
    if (pick) return pick.family === 'codex';
    // No pick: the Codex fast ladder no longer runs ahead of the Active Model
    // (it is only a fallback), so fast mode alone no longer makes a turn Codex's.
    return this.isCodexAvailable() && this.isCodexCliModel(this.currentModelId);
  }

  /**
   * True when the Auto Answer judge would run on Natively API: the first rung of
   * generateJudgeVerdict that is configured is the Natively one. Mirrors that
   * ladder without calling it: a dispatchable Fast Response pick (never
   * 'natively': resolveFastModelFamily excludes it), then the user's own Gemini,
   * Groq, OpenAI, DeepSeek or Claude key, and only then a Natively key.
   * Settings › Auto Answer uses it to leave the reference model's name out of
   * its cost estimate (Evin 2026-11-14): a Natively API user has no provider
   * list price to compare against.
   */
  public judgeRunsOnNatively(): boolean {
    if (!this.nativelyKey || this.isLocalOnlyMode || this.isProviderDisabled('natively')) return false;
    // A pick only takes the judge when its provider can run now (callFastModel
    // otherwise falls through to the ladder below; review 2026-11-15).
    const pick = this.fastModelId;
    const family = pick ? this.resolveFastModelFamily(pick) : null;
    if (pick && family && this.fastFamilyReady(family)) return false;
    if (this.client) return false;
    if (this.groqClient && !this._groqLocalDisabled) return false;
    if (this.openaiClient || this.deepseekClient || this.claudeClient) return false;
    return true;
  }

  /**
   * True when this turn routes through natively-api's SEQUENTIAL server-side
   * provider cascade (`${NATIVELY_API_URL}/v1/chat`) rather than straight to a
   * provider.
   *
   * F-301: the client's first-useful deadline must stay ABOVE the server's
   * AI_TTFT_BUDGET_MS (10s) on this route, because the server's cutover to the
   * next provider is the thing that actually RESCUES a slow turn — the client
   * can only give up. Callers use this to pick the deadline; see
   * firstUsefulDeadlineMs(). Mirrors isUsingOllama()/isUsingCodexCli().
   *
   * False while Fast Response Mode answers text on a Background Model: the pick
   * answers, not the cascade. Callers read this once for text AND screenshot
   * turns, and a screenshot never takes the fast path — but the only screenshot
   * budget that changes is 13s → 20s (the plain vision budget), never shorter.
   */
  public isUsingNativelyServerCascade(): boolean {
    const pick = this.fastPickForTextTurn();
    if (pick) return pick.family === 'natively';
    return this.currentModelId === 'natively';
  }

  /**
   * True when this turn goes to an endpoint the USER pointed us at, rather than
   * to a shipped provider-list entry.
   *
   * The distinction is the ENDPOINT, not whose key pays for it. A user's own
   * Gemini or Groq key still hits Google's or Groq's well-known API with a
   * sub-second healthy first token, so it belongs with the defaults. A Custom
   * Provider, a cURL provider, a LiteLLM gateway or an NVIDIA NIM base URL is an
   * address we have never measured and cannot see behind — it may be a proxy
   * fronting a slow upstream, a self-hosted container cold-starting, or a
   * queueing marketplace model.
   *
   * Ollama and Codex CLI are deliberately NOT here: they are local, and
   * isUsingOllama()/isUsingCodexCli() already give them the far longer cold-load
   * budget. A rung matching both would take the local one first.
   *
   * Callers use this to pick the deadline; see totalHardTimeoutMs() and
   * firstUsefulDeadlineMs(). Mirrors isUsingOllama()/isUsingCodexCli()/
   * isUsingNativelyServerCascade().
   *
   * With Fast Response Mode on a Background Model, a text turn is answered by
   * the pick, so this follows the pick; the Active Model's own rung asks
   * activeModelIsUserEndpoint(). On a screenshot turn the vision budget sits
   * above this one in the route table, so following the pick cannot shorten it.
   * isUsingCodexCli() and isUsingNativelyServerCascade() follow the pick too.
   */
  public isUsingUserEndpoint(): boolean {
    const pick = this.fastPickForTextTurn();
    if (pick) return FAST_PICK_USER_ENDPOINT_FAMILIES.has(pick.family);
    return this.activeModelIsUserEndpoint();
  }

  private activeModelIsUserEndpoint(): boolean {
    if (this.customProvider || this.activeCurlProvider) return true;
    // OpenRouter joins this class for the reason liveDeadlines.ts already names
    // at its budget comment: an OpenRouter model can be QUEUEING behind the
    // upstream it fronts, so it gets the user-supplied-endpoint budget rather
    // than a first-party provider's tighter one.
    // 9Router belongs here most literally of all: the address is the user's own
    // machine or their tunnel, and its whole purpose is to fail over between
    // upstreams AFTER accepting the request, so its first token can be waiting
    // on a cold provider two hops away.
    // AgentRouter joins for the reason Fluxion does: a reseller that picks its
    // upstream channel after accepting the request, whose Claude/GPT pool can
    // be cold or exhausted, so it takes the user-endpoint budget.
    // OpenCode is that reseller shape too (first tokens measured at 0.8–6 s
    // across its four protocols, 2026-11-19), and answerLatencyKey() already
    // measures it as a user endpoint — the two must agree.
    // Not behind an Ollama pick: currentModelId is then stale (custom / cURL returned above).
    return !this.ownEndpointSelected() && (this.isLiteLLMModel(this.currentModelId) || this.isNvidiaNimModel(this.currentModelId) || this.isOpenRouterModel(this.currentModelId) || this.isFluxionModel(this.currentModelId) || this.isNinerouterModel(this.currentModelId) || this.isAgentRouterModel(this.currentModelId) || this.isOpencodeModel(this.currentModelId));
  }

  /**
   * The image-optimisation preset this vision turn should use.
   *
   * Normally the caller's own choice, verbatim. Downgraded to `fast` only when
   * the Provider Performance Profile predicts this turn will blow its urgency
   * budget — Phase 18's "the profile says this workload is likely to be too slow
   * and an EXISTING mechanism responds". The mechanism is ImageOptimizer's
   * preset table, which already ships and which every vision call site already
   * passes a value from.
   *
   * Fails open to the requested preset on any error: a latency hint must never
   * be able to stop an image being sent.
   */
  /**
   * True in a coding session (the active mode's template is technical), where a
   * screenshot is code and must stay legible. Same predicate
   * ScreenUnderstandingService uses to pick the sharper `technical` preset.
   * Fails closed to FALSE — the only consequence is an eligible downgrade.
   */
  private isCodingSession(): boolean {
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { ModesManager } = require('./services/ModesManager');
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { isTechnicalModeTemplate } = require('./services/screen/technicalMode');
      return isTechnicalModeTemplate(ModesManager.getInstance().getActiveMode()?.templateType);
    } catch {
      return false;
    }
  }

  private imageProfileFor(
    requested: 'fast' | 'balanced' | 'technical' | 'best',
    approxInputChars: number,
  ): 'fast' | 'balanced' | 'technical' | 'best' {
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { imageProfileForTurn } = require('./llm/performance/wiring');
      return imageProfileForTurn(requested, {
        llmHelper: this,
        inputTokens: Math.ceil(Math.max(0, approxInputChars) / 4),
        // These sites serve both live and manual turns and cannot tell
        // which from here. `manual_chat_stream` is the CONSERVATIVE label: its
        // 20s budget is twice the live one, so a turn is only ever downgraded
        // when it would blow the more generous of the two.
        streamRoute: 'manual_chat_stream',
        isCode: this.isCodingSession(),
      });
    } catch {
      return requested;
    }
  }

  /**
   * Who is answering this turn, for the Provider Performance Profile.
   *
   * ADDITIVE AND READ-ONLY. It touches no instance state and changes no
   * decision — it exists so the deadline driver's `observe` hook can label a
   * measurement without every call site re-deriving the route from four
   * predicates (which is how WTA and manual chat came to disagree about the
   * same turn before the route table existed).
   *
   * The route is resolved in the SAME ORDER as `totalHardTimeoutMs`'s table,
   * and that ordering is load-bearing rather than stylistic: local first so a
   * local rung is never reclassified by another flag, then vision, then the
   * server cascade as an explicit branch rather than a fallthrough. A profile
   * keyed by a route resolved in a different order would file one route's
   * evidence under another's name, which is the exact failure the route table
   * was introduced to end.
   *
   * `providerId` is the coarse transport (`getCurrentProvider()`), NOT the
   * endpoint URL: the profile's network dimension already separates two
   * gateways, and putting a base URL in a profile key would put a user-supplied
   * address in a persisted file for no gain.
   */
  public performanceIdentity(hasImages: boolean = false): {
    providerId: string;
    modelId: string;
    route: 'local' | 'vision' | 'server_cascade' | 'user_endpoint' | 'default_provider';
    /**
     * Reported SEPARATELY from `route`, because the two are not the same
     * question. `route === 'local'` covers Ollama AND Codex CLI, while
     * `getModelCapabilities(id, isOllama)` needs to know specifically whether
     * this is an Ollama model — passing `false` for one returns the wrong
     * context window and the wrong vision answer. Inferring one from the other
     * is exactly the conflation that made a LiteLLM model report
     * `supportsImages: false`.
     */
    isOllama: boolean;
  } {
    // A Custom Provider's model is NOT `currentModelId`. That field holds the
    // selected-model id, which for a custom provider is whatever was selected
    // before/alongside it — measured live, a provider actually calling
    // `mistralai/mistral-nemo` was profiled under `gemini-3.8-flash`, so every
    // sample landed on a model that was never called. The model lives on the
    // provider record; fall back to its id, then to the selected id.
    //
    // Same failure one level up: with Fast Response Mode on a Background Model a
    // TEXT turn is answered by the pick, so its samples are filed under the pick.
    // A screenshot turn never takes the fast path, so it keeps the Active Model.
    const pick = hasImages ? null : this.fastPickForTextTurn();
    const custom: any = this.customProvider ?? this.activeCurlProvider;
    const modelId = pick ? pick.modelId : (custom
      ? (custom.model || custom.id || this.currentModelId)
      : this.currentModelId) || 'unknown';
    const providerId = pick
      ? this.fastPickProviderId(pick.family)
      : (() => { try { return this.getCurrentProvider(); } catch { return 'unknown'; } })();
    const route = (() => {
      if (pick) return this.fastPickRoute(pick.family);
      if (this.isUsingOllama() || this.isUsingCodexCli()) return 'local' as const;
      const nativelyCascade = this.currentModelId === 'natively';
      if (hasImages && !nativelyCascade) return 'vision' as const;
      if (nativelyCascade) return 'server_cascade' as const;
      if (this.activeModelIsUserEndpoint()) return 'user_endpoint' as const;
      return 'default_provider' as const;
    })();
    return { providerId, modelId, route, isOllama: this.isUsingOllama() };
  }

  public async getOllamaModels(): Promise<string[]> {
    const baseUrl = (this.ollamaUrl || "http://127.0.0.1:11434").replace('localhost', '127.0.0.1');

    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 5000);

      const response = await fetch(`${baseUrl}/api/tags`, {
        signal: controller.signal
      });

      clearTimeout(timeoutId);

      if (!response.ok) return [];

      const data = await response.json();
      if (data && data.models) {
        return data.models.map((m: any) => m.name);
      }

      return [];
    } catch (error: any) {
      // Connection refused/timeout — OllamaManager logs startup status.
      return [];
    }
  }

  /**
   * Installed models that can actually GENERATE — getOllamaModels() minus the
   * embedding-only ones.
   *
   * Kept separate rather than folded into getOllamaModels() on purpose. That
   * method's empty array already carries two meanings ("daemon down" and "daemon
   * up, nothing pulled"), and callers of the destructive restart path key off
   * them (see the comment below and forceRestartOllama's guard). Filtering in
   * place would add a THIRD meaning — "daemon up, models pulled, none can
   * generate" — to the same value, which is exactly the collapse that comment
   * exists to prevent: on a machine holding only the bootstrapped
   * nomic-embed-text, a healthy user-visible daemon would have read as missing.
   *
   * So: this is for callers PICKING a model to generate with. Liveness and
   * "is anything installed" keep asking getOllamaModels().
   */
  public async getOllamaGenerationModels(): Promise<string[]> {
    const baseUrl = (this.ollamaUrl || "http://127.0.0.1:11434").replace('localhost', '127.0.0.1');
    return filterOllamaGenerationModels(baseUrl, await this.getOllamaModels());
  }

  /**
   * Fast liveness probe for the Ollama daemon, distinct from getOllamaModels().
   *
   * getOllamaModels() returns [] for BOTH "daemon down" and "daemon up but no
   * models pulled". Callers that want to decide whether to (destructively)
   * restart Ollama must not conflate the two — a healthy daemon with zero
   * models must never be `kill -9`'d. This returns true iff /api/tags answers
   * with a 2xx within 1.5s, which means the daemon is alive regardless of how
   * many models it has.
   */
  public async isOllamaReachable(): Promise<boolean> {
    const baseUrl = (this.ollamaUrl || "http://127.0.0.1:11434").replace('localhost', '127.0.0.1');
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 1500);
      const response = await fetch(`${baseUrl}/api/tags`, { signal: controller.signal });
      clearTimeout(timeoutId);
      return response.ok;
    } catch {
      return false;
    }
  }

  /**
   * Authoritatively probe whether a single Ollama model supports vision via
   * /api/show `capabilities` (Ollama lists "vision" for multimodal models).
   * Falls back to the name heuristic when capabilities are absent (older
   * servers).
   *
   * Caching policy: only AUTHORITATIVE results (a real /api/show capabilities
   * answer) are cached. A transient probe failure (server down / timeout /
   * non-200) returns the name-heuristic guess but is NOT cached — otherwise a
   * momentary Ollama hiccup during the first probe would make a vision-capable
   * model with a non-standard name invisible to screenshots for the whole
   * session.
   */
  private async probeOllamaVision(modelId: string): Promise<boolean> {
    if (!modelId) return false;
    // The user's own answer in Settings beats /api/show and the name list.
    const forced = this.userVisionOverride('ollama', modelId);
    if (forced !== undefined) return forced;
    const cached = this.ollamaVisionCache.get(modelId);
    if (cached !== undefined) return cached;

    const baseUrl = (this.ollamaUrl || "http://127.0.0.1:11434").replace('localhost', '127.0.0.1');
    try {
      const resp = await fetch(`${baseUrl}/api/show`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: modelId }),
        signal: AbortSignal.timeout(5_000),
      });
      if (!resp.ok) return resolveOllamaVision(modelId, null); // transient — don't cache
      const json: any = await resp.json().catch((): any => null);
      const probed = ollamaVisionFromShow(json); // true/false (authoritative) or null
      const result = resolveOllamaVision(modelId, probed);
      // Cache only when the server gave us an authoritative capabilities answer.
      if (probed !== null) this.ollamaVisionCache.set(modelId, result);
      return result;
    } catch {
      // Probe failed (server down / timeout) — heuristic guess, not cached.
      return resolveOllamaVision(modelId, null);
    }
  }

  /**
   * The vision chain's view of refreshOllamaVisionModel(): the same probe, but
   * capped at OLLAMA_VISION_CHAIN_PROBE_BUDGET_MS and remembered when it comes up
   * empty. On a timeout the probe keeps running in the background (and is shared
   * with any concurrent caller), so a slow-but-alive daemon still populates
   * ollamaVisionModel for the next screenshot.
   */
  private async resolveOllamaVisionModelForChain(budgetMs: number = OLLAMA_VISION_CHAIN_PROBE_BUDGET_MS): Promise<string | null> {
    if (!this.useOllama) return null;
    if (this.ollamaVisionModel) return this.ollamaVisionModel;
    if (Date.now() < this.ollamaVisionNegativeUntil) return null;

    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), budgetMs);
    });
    const model = await Promise.race([this.refreshOllamaVisionModel(), timedOut]);
    clearTimeout(timer);
    if (!model) this.ollamaVisionNegativeUntil = Date.now() + OLLAMA_VISION_NEGATIVE_TTL_MS;
    return model;
  }

  /**
   * Resolve a vision-capable installed Ollama model and cache it in
   * `this.ollamaVisionModel`. Prefers the currently-active model when it is
   * itself vision-capable (no behavior change for users already on a vision
   * model); otherwise picks the FIRST installed vision-capable model (in
   * /api/tags order) so a screenshot can still be answered locally even when
   * the primary model is text-only. Returns the chosen model id, or null when
   * no installed model supports vision.
   *
   * Concurrent calls (init + switch + lazy-from-chain) share one in-flight
   * probe to avoid redundant /api/show round-trips.
   */
  public async refreshOllamaVisionModel(): Promise<string | null> {
    if (this.ollamaVisionRefreshInFlight) return this.ollamaVisionRefreshInFlight;
    const run = (async (): Promise<string | null> => {
      if (!this.useOllama) { this.ollamaVisionModel = null; return null; }
      try {
        const models = await this.getOllamaModels();
        if (models.length === 0) { this.ollamaVisionModel = null; return null; }

        // Prefer the active model if it's vision-capable.
        if (this.ollamaModel && models.includes(this.ollamaModel) && await this.probeOllamaVision(this.ollamaModel)) {
          this.ollamaVisionModel = this.ollamaModel;
          return this.ollamaVisionModel;
        }
        // Otherwise pick the first installed vision-capable model.
        for (const m of models) {
          if (await this.probeOllamaVision(m)) {
            this.ollamaVisionModel = m;
            console.log(`[LLMHelper] Ollama vision model resolved: ${m} (primary model ${this.ollamaModel || 'n/a'} is text-only)`);
            return m;
          }
        }
        this.ollamaVisionModel = null;
        return null;
      } catch (e: any) {
        console.warn('[LLMHelper] refreshOllamaVisionModel failed:', e?.message);
        this.ollamaVisionModel = null;
        return null;
      }
    })();
    this.ollamaVisionRefreshInFlight = run;
    try {
      return await run;
    } finally {
      this.ollamaVisionRefreshInFlight = null;
    }
  }

  public async forceRestartOllama(): Promise<boolean> {
    // 2026-07-07 fix: the user has NOT selected Ollama. Spawning ollama serve
    // here would contradict the recent startup gating contract — a fresh user
    // on a new PC who has never picked Ollama should not have it start as a
    // side-effect of an IPC the renderer fires on mount. Treat this as a
    // no-op and let the renderer know via `false` so the UI can show "Ollama
    // is not selected; switch to another provider."
    if (!this.useOllama) {
      console.log('[LLMHelper] forceRestartOllama: Ollama not selected — no-op (useOllama=false).');
      return false;
    }
    try {
      // GUARD: never tear down a HEALTHY, USER-MANAGED daemon. `kill -9` here
      // used to fire whenever getOllamaModels() came back empty — which is also
      // the state of a perfectly healthy Ollama that simply has no models pulled.
      // Killing it aborted in-flight embedding-model pulls and broke other apps
      // sharing the daemon. Only proceed with the destructive path when Ollama is
      // actually unreachable, OR when this app spawned it (app-managed).
      try {
        const reachable = await this.isOllamaReachable();
        if (reachable) {
          const { OllamaManager } = require('./services/OllamaManager');
          const appManaged = OllamaManager.getInstance().getIsAppManaged?.() === true;
          if (!appManaged) {
            console.log('[LLMHelper] forceRestartOllama: daemon reachable + user-managed — skipping destructive restart.');
            return true;
          }
        }
      } catch (guardErr: any) {
        // Probe failure is non-fatal — fall through to the legacy restart path.
        console.warn('[LLMHelper] forceRestartOllama guard probe failed (non-fatal):', guardErr?.message);
      }

      console.log('[LLMHelper] Attempting to force restart Ollama...');

      // 1. Stop a wedged Ollama daemon that still holds the port: only the
      // listener, only if it is Ollama, never this app (ollamaPortProcess.ts;
      // the old `lsof -t -i` + `kill -9` also killed connected clients, this
      // app included, and did nothing on Windows).
      try {
        const port = Number(new URL(this.ollamaUrl).port) || 11434;
        const { ollamaPidsListeningOn, stopOllamaPid } = require('./services/ollamaPortProcess');
        for (const pid of await ollamaPidsListeningOn(port)) {
          console.log(`[LLMHelper] Ollama (PID ${pid}) holds port ${port} but does not answer. Stopping it...`);
          await stopOllamaPid(pid);
        }
      } catch (e: any) {
        console.warn('[LLMHelper] Could not stop the Ollama holding the port (non-fatal):', e?.message ?? e);
      }

      // 2. Restart Ollama through the Manager (which handles polling and background spawn)
      // We don't want to use exec('ollama serve') here directly anymore to avoid duplicate tracking
      const { OllamaManager } = require('./services/OllamaManager');
      await OllamaManager.getInstance().ensureRunning({
        reason: 'user-action',
        selectedModel: this.ollamaModel || undefined,
        url: this.ollamaUrl,
      });

      return true;
    } catch (error) {
      console.error("[LLMHelper] Failed to restart Ollama:", error);
      return false;
    }
  }

  public getCurrentProvider(): "ollama" | "gemini" | "custom" | "codex-cli" | "antigravity" {
    if (this.customProvider) return "custom";
    if (!this.ownEndpointSelected() && this.isAntigravityModel(this.currentModelId)) return "antigravity";
    if (!this.ownEndpointSelected() && this.isCodexCliModel(this.currentModelId)) return "codex-cli";
    return this.useOllama ? "ollama" : "gemini";
  }

  public getCurrentModel(): string {
    return this.getCurrentModelDisplayName();
  }

  /**
   * Always returns a stable identifier (model ID, ollama model name, or custom
   * provider UUID) suitable for equality checks and persistence. Avoid using
   * {@link getCurrentModel} / {@link getCurrentModelDisplayName} for selection
   * comparisons — those return a display string that does not match option IDs.
   */
  public getCurrentModelId(): string {
    if (this.customProvider) return this.customProvider.id;
    if (this.activeCurlProvider) return this.activeCurlProvider.id;
    return this.useOllama ? this.ollamaModel : this.currentModelId;
  }

  /**
   * Snapshot the exact provider/model pair used by Direct Assist. Unlike the
   * legacy getCurrentProvider(), this identifies every supported provider and
   * never labels OpenAI/Claude/Groq selections as Gemini.
   */
  /**
   * Which provider answers a cloud model id, and under which model name. Null
   * when no adapter claims it. One classifier for the live selection
   * (getDirectAssistSelection) and for any id the Settings pane asks about
   * (visionSelectionForId), so the two cannot name a model differently.
   */
  private classifyCloudModel(selected: string): { provider: DirectAssistProvider; model: string } | null {
    // Gateway IDs can contain a nested vendor/model name (for example,
    // litellm/openai/gpt-4o). Classify those explicit prefixes before the
    // generic vendor predicates or the request escapes through the wrong
    // credential/client boundary.
    if (selected === 'natively') return { provider: 'natively', model: selected };
    // OpenCode's ids are the resold vendors' own, so every predicate below
    // would claim one. First, for the same reason as Fluxion.
    if (this.isOpencodeModel(selected)) return { provider: 'opencode', model: selected };
    if (this.isAntigravityModel(selected)) return { provider: 'antigravity', model: selected };
    if (this.isCodexCliModel(selected)) return { provider: 'codex-cli', model: this.codexModelForFastPick(selected) };
    if (this.isNvidiaNimModel(selected)) return { provider: 'nvidia_nim', model: selected };
    if (this.isOpenRouterModel(selected)) return { provider: 'openrouter', model: selected };
    // Fluxion's ids are the real vendors' own, so EVERY predicate below would
    // claim one if the prefix check did not come first — claude-*, gpt-*,
    // gemini-* and deepseek-v* are all live Fluxion catalogue entries.
    if (this.isFluxionModel(selected)) return { provider: 'fluxion', model: selected };
    // Fluxion's rule again: claude-*, gpt-* and deepseek-v* are all live
    // AgentRouter ids, so every vendor predicate below would claim one.
    if (this.isAgentRouterModel(selected)) return { provider: 'agentrouter', model: selected };
    if (this.isLiteLLMModel(selected)) return { provider: 'litellm', model: selected };
    // Same rule, same reason as Fluxion above: 9Router's ids carry a real
    // vendor segment (`ninerouter/openai/gpt-5`,
    // `ninerouter/gemini/gemini-3.6-flash`), so every predicate below would
    // claim one if this did not come first.
    if (this.isNinerouterModel(selected)) return { provider: 'ninerouter', model: selected };
    if (this.isGroqModel(selected)) return { provider: 'groq', model: selected };
    if (this.isOpenAiModel(selected)) return { provider: 'openai', model: selected };
    if (this.isClaudeModel(selected)) return { provider: 'claude', model: selected };
    if (this.isDeepseekModel(selected)) return { provider: 'deepseek', model: selected };
    if (this.isGeminiModel(selected)) return { provider: 'gemini', model: selected };
    return null;
  }

  public getDirectAssistSelection(): DirectAssistSelection {
    let provider: DirectAssistProvider;
    let model: string;

    if (this.customProvider) {
      provider = 'custom';
      model = this.customProvider.id;
    } else if (this.activeCurlProvider) {
      provider = 'curl';
      model = this.activeCurlProvider.id;
    } else if (this.useOllama) {
      provider = 'ollama';
      model = this.ollamaModel;
    } else {
      const cloud = this.classifyCloudModel(this.currentModelId);
      if (!cloud) throw new DirectAssistError('MODEL_UNAVAILABLE', 'The selected model has no Direct Assist adapter.');
      provider = cloud.provider;
      model = cloud.model;
    }

    if (!model || !model.trim()) {
      throw new DirectAssistError('NO_PROVIDER_CONFIGURED', 'No model is selected for Direct Assist.');
    }
    return Object.freeze({ provider, model });
  }

  /**
   * Plan the Direct Assist ladder.
   *
   * Every credential, capability and privacy boundary is applied HERE, as a
   * filter. A provider that fails one is absent from the returned list — it is
   * never opened and then refused at dispatch, because a rung that is going to
   * throw still costs an attempt, a backoff and a circuit-breaker mark.
   *
   * The adapters keep their own assertOutboundScopes call. This is not a
   * replacement for that backstop; it is the reason the backstop should never
   * fire on this path.
   */
  public listDirectAssistRungs(request: DirectAssistDispatchRequest): readonly DirectAssistRung[] {
    const selected = request.selection;
    const hasImages = (request.imagePaths?.length ?? 0) > 0;
    const selectedRung: DirectAssistRung = {
      provider: selected.provider,
      model: selected.model,
      priority: 0,
      isFallback: false,
    };

    // A blocking, non-streaming selection has no commit point: it gets no
    // ladder and no retry, exactly as before this feature existed.
    if (DIRECT_ASSIST_LADDER_INELIGIBLE_PROVIDERS.includes(selected.provider)) {
      return Object.freeze([selectedRung]);
    }
    // Provider fallback is unconditional: there is no setting and no toggle.
    // It only ever converts a hard failure into a recovered answer, and the
    // filters below — local-only mode, image capability, the privacy guards,
    // and the two hard-fail outbound scopes — are what decide where a request
    // may go. A preference was never the privacy control.

    const eligible = (provider: DirectAssistProvider, model: string): boolean => {
      if (DIRECT_ASSIST_LADDER_INELIGIBLE_PROVIDERS.includes(provider)) return false;
      if (provider === selected.provider) return false; // already rung 0
      // The prompt is sized for rung 0. The Natively API keeps only the start
      // of a longer message, and the CURRENT REQUEST is at the end, so as a
      // fallback it would answer without the question (#795).
      if (provider === 'natively' && request.userPrompt.length > NATIVELY_API_MESSAGE_CHAR_CAP) return false;
      const family = LLMHelper.PROVIDER_LABEL_FAMILY[provider] ?? provider;
      if (this.isProviderDisabled(family)) return false;
      if (!this.directProviderHasCredential(provider)) return false;
      // Third arg is `CurlProvider | null`, NOT optional — pass null, not
      // undefined. `custom`/`curl` are never fallback candidates, so neither
      // provider argument can matter here.
      if (hasImages && !this.directSelectionSupportsImages({ provider, model }, null, null)) {
        return false;
      }
      // Privacy boundaries, evaluated rather than caught. Both throw on
      // refusal, which is the contract they were written for.
      try {
        this.assertOutboundImagesAllowed(provider, hasImages);
      } catch {
        return false;
      }
      if (this.isLocalOnlyMode && !isLocalVisionProvider(provider, {
        customProviderIsLocal: customProviderIsLocal(this.customProvider),
      })) {
        return false;
      }
      // Outbound scopes: mirror the dispatcher's TWO HARD-FAIL branches only.
      // `getDeniedOutboundScopes` takes no provider, so calling it bare would
      // filter every rung identically — and worse, most denied scopes are
      // handled by STRIPPING the block and proceeding, not by refusing. Only
      // these two end a request, so only these two disqualify a rung:
      //   • `screenshots` denied while the request carries images
      //   • `transcript` denied while the prompt carries the current turn's
      //     speech (that IS the question; answering without it answers a
      //     different, incomplete one)
      // A LOCAL rung is exempt, exactly as directProviderIsLocal makes it
      // exempt in the dispatcher.
      const rungIsLocal = provider === 'ollama'
        || (provider === 'custom' && customProviderIsLocal(this.customProvider));
      if (!rungIsLocal) {
        const denied = this.getDeniedOutboundScopes(
          request.userPrompt,
          [...(request.imagePaths ?? [])],
          this.inferEmbeddedMessageScopes(request.userPrompt),
        );
        if (hasImages && denied.includes('screenshots')) return false;
        if (denied.includes('transcript')
          && request.userPrompt.includes(DIRECT_ASSIST_CURRENT_TURN_SPEECH_MARKER)) {
          return false;
        }
      }
      return true;
    };

    const rungs: DirectAssistRung[] = [selectedRung];
    let priority = 1;
    for (const { provider, model } of this.directFallbackCandidates()) {
      if (!eligible(provider, model)) continue;
      rungs.push({ provider, model, priority: priority++, isFallback: true });
    }
    return Object.freeze(rungs);
  }

  /**
   * Fallback preference order, mirroring the live cloud chain's priorities.
   * Every id is the module constant this file already uses for that family —
   * do NOT introduce new default-model accessors, and do not hardcode strings.
   */
  private directFallbackCandidates(): { provider: DirectAssistProvider; model: string }[] {
    const candidates: { provider: DirectAssistProvider; model: string }[] = [
      { provider: 'natively', model: 'natively' },
      { provider: 'gemini', model: GEMINI_FLASH_MODEL },
      { provider: 'openai', model: OPENAI_MODEL },
      { provider: 'claude', model: CLAUDE_MODEL },
      { provider: 'groq', model: GROQ_MODEL },
      { provider: 'antigravity', model: this.antigravityFallbackModel() || '' },
      // OpenCode has no default-model constant: the only sensible rung is the
      // model the user promoted on the card. Absent → the rung is dropped,
      // exactly as an unset Ollama model is. Read through CredentialsManager
      // because this runs on a bare-prototype harness too, where an instance
      // field would never have been initialised.
      ...(() => {
        try {
          const { CredentialsManager } = require('./services/CredentialsManager');
          const preferred = CredentialsManager.getInstance().getPreferredModel('opencode');
          return preferred && preferred.startsWith('opencode/')
            ? [{ provider: 'opencode' as const, model: preferred }]
            : [];
        } catch {
          return [];
        }
      })(),
      // Instance field, empty when Ollama is on auto-detect — the filter below
      // then drops the rung rather than dispatching to a nameless model. Read
      // defensively: a bare-prototype caller (see the ladder test harness)
      // never ran the constructor, so the field initializer never set this.
      { provider: 'ollama', model: this.ollamaModel ?? '' },
    ];
    return candidates.filter((c) => c.model.length > 0);
  }

  private directProviderHasCredential(provider: DirectAssistProvider): boolean {
    switch (provider) {
      case 'natively': return this.hasNatively();
      case 'gemini': return !!this.client;
      case 'openai': return !!this.openaiClient;
      case 'claude': return !!this.claudeClient;
      case 'groq': return !!this.groqClient;
      case 'deepseek': return !!this.deepseekClient;
      case 'nvidia_nim': return !!this.nvidiaNimClient;
      case 'openrouter': return !!this.openrouterClient;
      case 'fluxion': return this.hasFluxionCredential();
      case 'agentrouter': return this.hasAgentRouterCredential();
      case 'litellm': return !!this.litellmClient;
      case 'ninerouter': return !!this.ninerouterClient;
      case 'opencode': return this.hasOpencodeCredential();
      case 'ollama': return this.useOllama;
      case 'antigravity': return !!this.antigravityFallbackModel();
      default: return false;
    }
  }

  /**
   * Returns true if at least one LLM provider (cloud, gateway, local, OAuth, or custom)
   * is configured and ready to handle requests.
   * Useful for background tasks (e.g. prompt compilation) to avoid churning
   * through fallback ladders when no provider is configured.
   */
  public hasAnyConfiguredProvider(): boolean {
    return Boolean(
      this.client ||
      this.openaiClient ||
      this.claudeClient ||
      this.groqClient ||
      this.deepseekClient ||
      this.nvidiaNimClient ||
      this.openrouterClient ||
      this.litellmClient ||
      this.ninerouterClient ||
      this.hasOpencodeCredential() ||
      this.hasFluxionCredential() ||
      this.hasAgentRouterCredential() ||
      this.hasNatively() ||
      this.customProvider ||
      this.activeCurlProvider ||
      this.isCodexAvailable() ||
      this.antigravityFallbackModel() ||
      this.useOllama
    );
  }

  /**
   * Direct Assist provider boundary. The request is copied synchronously so a
   * later Settings/model change cannot alter an in-flight dispatch. The
   * returned generator invokes exactly one adapter and contains no fallback.
   */
  public streamDirectAssist(
    request: DirectAssistDispatchRequest,
    abortSignal?: AbortSignal,
    rung?: DirectAssistRung,
  ): AsyncGenerator<string, void, unknown> {
    if (!request?.selection?.provider || !request.selection.model) {
      throw new DirectAssistError('NO_PROVIDER_CONFIGURED', 'Direct Assist requires a selected provider and model.');
    }

    const frozenRequest: DirectAssistDispatchRequest = Object.freeze({
      requestId: request.requestId,
      selection: Object.freeze({
        provider: request.selection.provider,
        model: request.selection.model,
      }),
      systemPrompt: request.systemPrompt,
      userPrompt: request.userPrompt,
      imagePaths: Object.freeze([...request.imagePaths]),
    });
    // The ladder decides WHO answers; request.selection stays the record of who
    // the user picked (the `done` event and the terminal outcome still report
    // the rung that actually answered, supplied by the caller).
    const provider = rung?.provider ?? request.selection.provider;
    const model = rung?.model ?? request.selection.model;
    const custom = provider === 'custom'
      ? this.snapshotDirectCustomProvider(model)
      : null;
    const curl = provider === 'curl' && this.activeCurlProvider?.id === model
      ? Object.freeze({ ...this.activeCurlProvider })
      : null;

    return this.streamDirectAssistFrozen(frozenRequest, custom, curl, abortSignal, rung);
  }

  private snapshotDirectCustomProvider(modelId: string): CustomProvider | null {
    const provider = this.customProvider?.id === modelId
      ? this.customProvider
      : this.configuredCustomProviders.find((candidate) => candidate.id === modelId) ?? null;
    return provider ? Object.freeze({ ...provider }) : null;
  }

  /**
   * The facts only this process holds, for the vision resolver: Ollama's
   * /api/show results, 9Router's catalogue, the active custom/cURL provider,
   * and what provider catalogues published (visionCapabilityStore).
   */
  private visionFacts(
    selection: { provider: DirectAssistProvider; model: string },
    custom: CustomProvider | null = this.customProvider,
    curl: CurlProvider | null = this.activeCurlProvider,
  ): VisionFacts {
    return {
      ollamaReportsVision: (m) => this.ollamaVisionCache.get(m),
      ninerouterVisionModels: selection.provider === 'ninerouter' ? [...this.ninerouterVisionModels] : undefined,
      // The persisted catalogue subset, so a resolver call works even when the
      // vision store was written by an older build or a failed write. Derived
      // from the routing metadata, which is the same catalogue.
      opencodeVisionModels: selection.provider === 'opencode'
        ? Object.entries(this.opencodeModelMeta).filter(([, m]) => m.vision === true).map(([id]) => id)
        : undefined,
      customProvider: selection.provider === 'curl' ? curl : custom,
      providerReportsVision: (provider, routed) => storedVisionAnswer(provider, routed, this.visionStoreBaseURL(provider)),
      testedVision: (provider, routed) => storedVisionTest(provider, routed, this.visionStoreBaseURL(provider))?.reads,
      overriddenVision: (provider, routed) => this.userVisionOverride(provider, routed),
    };
  }

  /** The user's Auto / On / Off answer for a model (Settings › AI Providers): true, false, or undefined on Auto. */
  private userVisionOverride(provider: string, routedModel: string): boolean | undefined {
    return storedVisionOverride(provider, routedModel, this.visionStoreBaseURL(provider));
  }

  // ── "Reads images: Auto / On / Off" for Settings (phase 4) ────────────────

  private visionCapabilityListener: (() => void) | null = null;
  /** main: told whenever an answer changed (a setting, a finished test), to refresh open windows. */
  public onVisionCapabilityChanged(listener: (() => void) | null): void { this.visionCapabilityListener = listener; }
  private visionCapabilityChanged(): void {
    try { this.visionCapabilityListener?.(); } catch { /* a listener never breaks a turn */ }
  }

  /**
   * The provider and model a PICKER id names: `ollama-<tag>`, `natively`,
   * `antigravity:<id>`, `codex-cli[:<model>]`, a gateway's routed id, or a
   * vendor's bare id. Null for anything else — a custom or cURL provider has
   * its own "Screenshot / Vision Support" control and is not asked here.
   */
  private visionSelectionForId(id: string): { provider: DirectAssistProvider; model: string } | null {
    const picked = String(id ?? '').trim();
    if (!picked) return null;
    if (picked.startsWith('ollama-')) {
      const tag = picked.slice('ollama-'.length);
      return tag ? { provider: 'ollama', model: tag } : null;
    }
    return this.classifyCloudModel(picked);
  }

  /** Can the one-time image test ask this model right now? */
  private visionTestAllowed(selection: { provider: DirectAssistProvider; model: string }): boolean {
    if (!this.visionProbingEnabled || this.isLocalOnlyMode) return false;
    if (!LLMHelper.VISION_TESTABLE.has(selection.provider)) return false;
    if (!this.directProviderHasCredential(selection.provider) || this.isProviderDisabled(selection.provider)) return false;
    try {
      this.assertOutboundImagesAllowed(selection.provider, true);
      return !this.getDeniedOutboundScopes(VISION_PROBE_QUESTION, ['probe.png'], []).includes('screenshots');
    } catch { return false; }
  }

  private describeVisionSelection(selection: { provider: DirectAssistProvider; model: string }): VisionModelState {
    const facts = this.visionFacts(selection);
    const inForce = resolveVision(selection, facts);
    const auto = resolveVisionAuto(selection, facts);
    const forced = this.userVisionOverride(selection.provider, selection.model);
    const tested = storedVisionTest(selection.provider, selection.model, this.visionStoreBaseURL(selection.provider));
    return {
      setting: forced === undefined ? 'auto' : forced ? 'on' : 'off',
      reads: inForce.reads,
      source: inForce.source,
      auto: { reads: auto.reads, source: auto.source, ...(auto.source === 'test' && tested ? { testedAt: tested.at } : {}) },
      provider: selection.provider,
      checking: this.visionProbe?.isRunning(selection) ?? false,
      testable: this.visionTestAllowed(selection),
    };
  }

  /** What Settings shows for each picker id; null for an id that has no row control (custom, cURL, unknown). */
  public describeVisionModels(ids: readonly string[]): Record<string, VisionModelState | null> {
    const out: Record<string, VisionModelState | null> = {};
    for (const id of Array.isArray(ids) ? ids.slice(0, 2000) : []) {
      if (typeof id !== 'string') continue;
      const selection = this.visionSelectionForId(id);
      out[id] = selection ? this.describeVisionSelection(selection) : null;
    }
    return out;
  }

  /** Save the user's answer for one picker id. Null when the id has no row control. */
  public setVisionSetting(id: string, setting: 'auto' | 'on' | 'off'): VisionModelState | null {
    const selection = this.visionSelectionForId(id);
    if (!selection || !['auto', 'on', 'off'].includes(setting)) return null;
    getVisionCapabilityStore().setOverride(
      selection.provider, this.visionStoreBaseURL(selection.provider), visionWireModel(selection.provider, selection.model),
      setting === 'auto' ? null : setting === 'on',
    );
    if (selection.provider === 'ollama') {
      // The remembered "which installed model reads images" was chosen under
      // the old answer: look again on the next screenshot.
      this.ollamaVisionModel = null;
      this.ollamaVisionNegativeUntil = 0;
    }
    // Back on Auto with nothing known: the selected model is tested as it
    // would have been when it was picked.
    if (setting === 'auto') this.maybeProbeSelectedVision();
    this.visionCapabilityChanged();
    return this.describeVisionSelection(selection);
  }

  /**
   * "Test again" (Settings): forget the saved result and ask the model now.
   * The way out of a wrong "can't read images" that does not need the user to
   * know better than the test. Nothing is sent when the test may not run
   * (local-only mode, screenshots kept on this device, no key, provider off)
   * or when the user has answered for this model themselves.
   */
  public async retestVision(id: string): Promise<VisionModelState | null> {
    const selection = this.visionSelectionForId(id);
    if (!selection) return null;
    let inconclusive = false;
    if (this.userVisionOverride(selection.provider, selection.model) === undefined && this.visionTestAllowed(selection)) {
      const run = this.getVisionProbe().ensure(selection, { force: true }).catch(() => 'unknown' as const);
      this.visionCapabilityChanged();   // "Checking…"
      const outcome = await run;
      // An inconclusive re-test must not leave the OLD answer standing as if it
      // had been confirmed: the model is "not known" until a test settles it.
      if (outcome === 'unknown') {
        inconclusive = true;
        getVisionCapabilityStore().forgetTest(selection.provider, this.visionStoreBaseURL(selection.provider), visionWireModel(selection.provider, selection.model));
      }
      this.visionCapabilityChanged();
    }
    // The row says so: a test that could not finish (no credit, rate limit,
    // provider down) otherwise looks like a button that did nothing.
    return { ...this.describeVisionSelection(selection), ...(inconclusive ? { inconclusive: true } : {}) };
  }

  /** Providers the one-time test can ask. The rest are decided by their route, their own table, or /api/show. */
  private static readonly VISION_TESTABLE: ReadonlySet<string> = new Set(
    ['openai', 'claude', 'gemini', 'deepseek', 'nvidia_nim', 'openrouter', 'fluxion', 'agentrouter', 'litellm', 'ninerouter', 'opencode'],
  );

  public enableVisionProbing(): void { this.visionProbingEnabled = true; }

  /** The address a self-hosted provider's answers are saved under; '' for hosted services. */
  private visionStoreBaseURL(provider: string): string {
    if (provider === 'litellm') return normalizeVisionBaseURL(this.litellmBaseURL);
    if (provider === 'ninerouter') return normalizeVisionBaseURL(this.ninerouterBaseURL);
    return '';
  }

  private getVisionProbe(): VisionProbe {
    if (this.visionProbe) return this.visionProbe;
    const wire = (s: { provider: string; model: string }) => s.model.startsWith(`${s.provider}/`) ? s.model.slice(s.provider.length + 1) : s.model;
    this.visionProbe = new VisionProbe({
      // Through Direct Assist's own boundary: its provider, private-vision and
      // screenshots-scope gates all run, then the exact adapter for this
      // provider and model. Below the layers that write usage, latency, vision
      // health or model discovery, so a test leaves no trace in any of them.
      ask: (selection, imagePath, signal) => this.streamDirectAssistFrozen(
        {
          requestId: `vision-probe-${randomUUID()}`,
          selection: { provider: selection.provider, model: selection.model },
          systemPrompt: VISION_PROBE_SYSTEM, userPrompt: VISION_PROBE_QUESTION, imagePaths: [imagePath],
        },
        null, null, signal, undefined, { visionProbe: true },
      ),
      // os.tmpdir() with a unique name, removed when the stream ends: Windows
      // keeps a file locked while an adapter is still reading it.
      writeImage: (png) => {
        const file = path.join(os.tmpdir(), `natively-vision-test-${randomUUID()}.png`);
        fs.writeFileSync(file, png);
        return file;
      },
      removeImage: (file) => { fs.rmSync(file, { force: true }); },
      recorded: (s) => getVisionCapabilityStore().tested(s.provider, this.visionStoreBaseURL(s.provider), wire(s)),
      record: (s, reads) => {
        getVisionCapabilityStore().recordTest(s.provider, this.visionStoreBaseURL(s.provider), wire(s), reads);
        this.visionCapabilityChanged();
      },
      keyOf: (s) => `${s.provider}|${this.visionStoreBaseURL(s.provider)}|${wire(s)}`,
      log: (m) => console.log(m),
    });
    return this.visionProbe;
  }

  /**
   * Test the selected model once, in the background, when nothing yet says
   * whether it reads images (or its saved test is over 30 days old — the probe
   * decides freshness). Never awaited: the answer path does not wait on it.
   */
  private maybeProbeSelectedVision(opts: { force?: boolean } = {}): void {
    if (!this.visionProbingEnabled) return;
    let selection: DirectAssistSelection;
    try { selection = this.getDirectAssistSelection(); } catch { return; }
    if (!LLMHelper.VISION_TESTABLE.has(selection.provider)) return;
    if (!this.directProviderHasCredential(selection.provider) || this.isProviderDisabled(selection.provider)) return;
    const verdict = this.visionVerdict(selection);
    // The user answered for this model (On or Off): nothing to find out, and
    // Off also means "send it no image", the test image included.
    if (verdict.source === 'override') return;
    if (!opts.force && verdict.reads !== 'unknown' && verdict.source !== 'test') return;
    // Nothing is sent when screenshots may not leave this device; the boundary
    // would refuse anyway, and there is no point drawing an image first.
    try {
      this.assertOutboundImagesAllowed(selection.provider, true);
      if (this.getDeniedOutboundScopes(VISION_PROBE_QUESTION, ['probe.png'], []).includes('screenshots')) return;
    } catch { return; }
    void this.getVisionProbe().ensure(selection, opts).catch(() => { /* a probe never surfaces an error */ });
  }

  /**
   * The on-the-spot test (2026-10-01): a screenshot arrived, nothing configured
   * can read it, and nothing yet says whether the SELECTED model reads images.
   * Instead of refusing, ask the model the one-time test question now and send
   * the screenshot only if it passes.
   *
   * True only for a pass. False at once — no test image is sent — when testing
   * is off, in local-only mode, when screenshots may not leave this device,
   * for a provider that cannot be tested, or when an answer already exists
   * (a saved "no" is not asked again). The test goes through the same boundary
   * as the background one (VisionProbe → streamDirectAssistFrozen), joins a
   * test already in flight, and a test slower than its budget is "not known":
   * a timeout is never recorded as "no".
   */
  private async testSelectedVisionNow(): Promise<boolean> {
    if (!this.visionProbingEnabled || this.isLocalOnlyMode) return false;
    let selection: DirectAssistSelection;
    try { selection = this.getDirectAssistSelection(); } catch { return false; }
    if (!LLMHelper.VISION_TESTABLE.has(selection.provider)) return false;
    if (!this.directProviderHasCredential(selection.provider) || this.isProviderDisabled(selection.provider)) return false;
    if (this.visionVerdict(selection).reads !== 'unknown') return false;
    try {
      this.assertOutboundImagesAllowed(selection.provider, true);
      if (this.getDeniedOutboundScopes(VISION_PROBE_QUESTION, ['probe.png'], []).includes('screenshots')) return false;
    } catch { return false; }
    console.log(`[VisionProbe] nothing configured can read this screenshot — testing ${selection.provider} ${selection.model} now`);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const budget = this.visionInlineTestBudgetMs ?? VISION_INLINE_TEST_BUDGET_MS;
    const timedOut = new Promise<'unknown'>((resolve) => { timer = setTimeout(() => resolve('unknown'), budget); });
    try {
      const outcome = await Promise.race([
        this.getVisionProbe().ensure(selection).catch(() => 'unknown' as const),
        timedOut,
      ]);
      return outcome === 'yes';
    } finally {
      clearTimeout(timer);
    }
  }

  /** The vision resolver's answer for a selection. See electron/llm/visionResolver.ts. */
  private visionVerdict(
    selection: { provider: DirectAssistProvider; model: string },
    custom: CustomProvider | null = this.customProvider,
    curl: CurlProvider | null = this.activeCurlProvider,
  ): VisionVerdict {
    return resolveVision(selection, this.visionFacts(selection, custom, curl));
  }

  private directSelectionSupportsImages(
    selection: DirectAssistSelection,
    custom: CustomProvider | null,
    curl: CurlProvider | null,
  ): boolean {
    switch (selection.provider) {
      // OpenRouter publishes which models read images and refuses an image to
      // the rest (2026-10-01). With its catalogue saying "no", Direct Assist
      // gives its own clear refusal instead of forwarding into OpenRouter's 404;
      // with no catalogue yet it forwards, as every gateway below does.
      case 'openrouter': {
        const reads = readsImages(this.visionVerdict(selection, custom, curl), true);
        // Refusing on the catalogue's "no": make sure it isn't a stale one (a
        // no-op while the data is fresh). The refresh otherwise only runs on
        // setModel, and a model can stay selected for days.
        if (!reads) void this.refreshOpenRouterVisionData();
        return reads;
      }
      case 'litellm':
      case 'nvidia_nim':
      case 'fluxion':
      case 'agentrouter':
      // 9Router belongs with them rather than with its own vision seat's
      // per-model gate, and the difference is deliberate. The vision CHAIN
      // chooses whether to recruit 9Router for a screenshot turn at all, so
      // refusing a text-only model there costs nothing — another rung answers.
      // Direct Assist has no other rung: the user picked this model for this
      // question. Dropping the image here would answer it blind and say
      // nothing, which is worse than forwarding it and surfacing the
      // upstream's own error.
      case 'ninerouter':
        // These adapters are image-forwarding gateways whose catalogues can
        // contain newly-added upstream vision models that are unknown to the
        // app's static capability table. Preserve the image and exact model;
        // an unsupported upstream returns a normal provider error, never a
        // fallback or a text-only retry.
        //
        //
        // Since 2026-10-01 that holds for a model nothing is KNOWN about. One
        // that its catalogue or a one-time test marks text-only is refused here
        // with Direct Assist's own clear message — a refusal, not a dropped
        // image. For 9Router that matters most: it returns HTTP 200 for an
        // image sent to a text-only model, so forwarding a known "no" was the
        // blind answer, not the honest error the paragraph above hoped for.
        //
        // One rule with the screenshot seats (gatewaySeatReadsImages): unknown
        // forwards for these gateways EXCEPT AgentRouter, which needs evidence —
        // its deepseek-v4-pro answers HTTP 200 without seeing the image, and the
        // chat path and the pre-pass already refused what this forwarded.
        //
        // OpenCode belongs here for exactly 9Router's reason: its catalogue is
        // the only trustworthy answer, and a known text-only model answers
        // HTTP 200 without reading the image.
      case 'opencode':
        return gatewaySeatReadsImages(selection.provider as Parameters<typeof gatewaySeatReadsImages>[0], selection.model, this.visionFacts(selection, custom, curl));
      default:
        // Everything else asks the resolver (2026-10-01). Unknown stays "no"
        // for a direct selection, exactly as the name table answered: Direct
        // Assist has no other rung, and an image a model cannot read is
        // answered blind.
        return readsImages(this.visionVerdict(selection, custom, curl), false);
    }
  }

  private async *streamDirectAssistFrozen(
    request: DirectAssistDispatchRequest,
    custom: CustomProvider | null,
    curl: CurlProvider | null,
    abortSignal?: AbortSignal,
    rung?: DirectAssistRung,
    // The one-time vision test (2026-10-01) asks through this exact boundary,
    // so a passed test means a real screenshot takes the same path. It skips
    // ONE check — "does this model read images", which is the question the test
    // exists to answer. Every privacy and provider gate below still applies.
    opts?: { visionProbe?: boolean },
  ): AsyncGenerator<string, void, unknown> {
    if (abortSignal?.aborted) return;

    // The ladder decides WHO answers; request.selection stays the record of who
    // the user picked (the `done` event and the terminal outcome still report
    // the rung that actually answered, supplied by the caller).
    const provider = rung?.provider ?? request.selection.provider;
    const model = rung?.model ?? request.selection.model;
    const imagePaths = [...request.imagePaths];
    for (const imagePath of imagePaths) {
      try {
        if (!fs.statSync(imagePath).isFile()) throw new Error('not a regular file');
      } catch {
        throw new DirectAssistError('INVALID_ATTACHMENT', 'An image attachment is no longer available.');
      }
    }
    // Screenshots re-attached from earlier turns are optional context, so every
    // check below DROPS them where the current turn's own attachments would
    // hard-fail. The alternative — one evicted file, an image-less model or a
    // privacy setting failing an ordinary typed question that merely happens to
    // follow a screenshot — would make follow-up questions worse than the
    // no-memory behaviour this replaces. The <recent_transcript> breadcrumb
    // still tells the model a screenshot existed and is not in this request.
    let carriedImagePaths = [...(request.historyImagePaths ?? [])].filter((imagePath) => {
      try {
        return fs.statSync(imagePath).isFile();
      } catch {
        return false;
      }
    });
    const disabledFamily = provider === 'codex-cli'
      ? 'codex-cli'
      : provider === 'curl' || provider === 'custom'
        ? 'custom'
        : provider;
    if (this.isProviderDisabled(disabledFamily)) {
      throw new ProviderDisabledError(provider);
    }
    if (!opts?.visionProbe && !this.directSelectionSupportsImages({ provider, model }, custom, curl)) {
      // Cleared BEFORE the throw below so a text-only turn on a text-only model
      // still answers instead of failing on an image the user did not attach.
      carriedImagePaths = [];
      if (imagePaths.length) {
        // The capability CHECK stays on `model` — the rung actually about to
        // be dispatched, fallback or not. The message names
        // request.selection.model instead: on a fallback rung `model` is a
        // provider the user never picked, and telling them THAT model
        // rejected their image would name something they never selected.
        throw new DirectAssistError(
          'MODEL_DOES_NOT_SUPPORT_IMAGES',
          `The selected ${request.selection.model} model does not support image input.`,
        );
      }
    }
    if (provider === 'custom' || provider === 'curl') {
      if (imagePaths.length > 1) {
        throw new DirectAssistError(
          'INVALID_ATTACHMENT',
          'The selected custom provider accepts at most one image per request.',
        );
      }
      carriedImagePaths = carriedImagePaths.slice(0, Math.max(0, 1 - imagePaths.length));
    }

    // Direct Assist bypasses the legacy context assembler, so enforce the
    // existing provider-data-scope policy here before the sole dispatch. The
    // request builder emits the same recognized scope tags as legacy/V3.
    const directProviderIsLocal = provider === 'ollama'
      || (provider === 'custom' && customProviderIsLocal(custom))
      || (provider === 'curl' && customProviderIsLocal(curl));
    if (this.isLocalOnlyMode && !directProviderIsLocal) {
      throw new DirectAssistError('PROVIDER_ERROR', 'Cloud providers are disabled in local-only mode.');
    }
    // Text read off a screenshot that was kept on this device (an earlier
    // turn's description, carried in the history): only a provider on this
    // device may have it. Checked here because some Direct adapters pass an
    // empty text to assertOutboundScopes. `ollama` is the daemon the user
    // configured, and one on another machine is not this device.
    const directOnDevice = provider === 'ollama'
      ? customProviderIsLocal({ curlCommand: this.ollamaUrl })
      : directProviderIsLocal;
    if (!directOnDevice && (hasOnDeviceScreenText(request.userPrompt) || hasOnDeviceScreenText(request.systemPrompt))) {
      throw new DirectAssistError('SCREENSHOT_BLOCKED_BY_PRIVACY', ON_DEVICE_SCREEN_REFUSED_MESSAGE);
    }
    // This is the shared last boundary for every Direct image dispatch. The
    // provider-specific streamers are intentionally not trusted to remember
    // private_vision: a cloud Natively request, for example, otherwise reaches
    // its transport without passing through assertOutboundScopes. Verified
    // local Direct providers may still perform private vision on-device.
    if (imagePaths.length > 0 && !directProviderIsLocal) {
      this.assertOutboundImagesAllowed(provider, true);
    }
    const directScopes = this.inferEmbeddedMessageScopes(request.userPrompt);
    const deniedScopes = directProviderIsLocal
      ? []
      : this.getDeniedOutboundScopes(request.userPrompt, imagePaths, directScopes);
    if (deniedScopes.includes('screenshots')) {
      throw new DirectAssistError(
        'SCREENSHOT_BLOCKED_BY_PRIVACY',
        'Screenshots and current page data are disabled for cloud providers.',
      );
    }
    // scopesForPayload()'s 'transcript' tag is a last-boundary backstop that
    // fires on ANY non-empty prompt text, not only when the prompt actually
    // carries transcript-derived content — Direct Assist's userPrompt always
    // has a "CURRENT REQUEST" section, so it fires on every request.
    //
    // directScopes.includes('transcript') is NOT the right gate either:
    // meetingTranscript (the live session's recent speech, added unconditionally
    // to every Direct Assist request) is correctly tagged
    // <evidence source_type="MEETING_TRANSCRIPT">, so directScopes includes
    // 'transcript' on almost every request during a live meeting. Gating the
    // hard block on that would re-fail every typed/reference-file question
    // the instant any meeting audio exists, regardless of relevance.
    //
    // The only case that must hard-fail rather than silently strip-and-
    // continue is screenshot's CURRENT TURN SPEECH: it IS the current
    // request (see this file's system-prompt authority line), so answering
    // with it removed would answer a different, incomplete question.
    // meetingTranscript, history and everything else are optional context by
    // design — stripDeniedScopedBlocksFromMessage below removes them and the
    // request proceeds, same as the legacy chat path.
    if (deniedScopes.includes('transcript') && request.userPrompt.includes(DIRECT_ASSIST_CURRENT_TURN_SPEECH_MARKER)) {
      throw new DirectAssistError(
        'TRANSCRIPT_BLOCKED_BY_PRIVACY',
        'Transcript data is disabled for cloud providers, so this request was not sent.',
      );
    }
    if (carriedImagePaths.length) {
      // 'transcript' strips <recent_transcript>, and that block holds the ONLY
      // text binding each carried screenshot to the turn it came from. Sending
      // the images without it hands the model unexplained pictures of a screen
      // from several turns ago, which it will answer from with confidence —
      // strictly worse than sending nothing.
      if (deniedScopes.includes('transcript')) {
        carriedImagePaths = [];
      } else if (!directProviderIsLocal) {
        // RE-EVALUATE WITH THE CARRIED IMAGES IN THE SET.
        //
        // `deniedScopes` above was computed from `imagePaths`, and
        // scopesForPayload only tags 'screenshots' when that array is non-empty.
        // On a text-only follow-up carrying earlier screenshots it is empty, so
        // 'screenshots' was never in deniedScopes and this guard passed on a
        // decision made about a payload that did not contain the images.
        // Measured with the scope denied: [] with the current-turn set, and
        // ['screenshots'] once a carried image is included.
        //
        // The images were then pushed, and the per-streamer
        // assertOutboundScopes saw them and THREW — turning an ordinary typed
        // question into a hard failure, the opposite of the drop-never-fail
        // contract this block documents.
        const deniedWithCarried = this.getDeniedOutboundScopes(
          request.userPrompt, [...imagePaths, ...carriedImagePaths], directScopes,
        );
        if (deniedWithCarried.includes('screenshots')) {
          carriedImagePaths = [];
        } else {
        // The current turn's images already passed this above; this covers a
        // turn that carries earlier ones and attaches none of its own.
          try {
            this.assertOutboundImagesAllowed(provider, true);
          } catch {
            carriedImagePaths = [];
          }
        }
      }
    }
    if (carriedImagePaths.length) imagePaths.push(...carriedImagePaths);
    const directUserPrompt = deniedScopes.length
      ? this.stripDeniedScopedBlocksFromMessage(request.userPrompt, deniedScopes)
      : request.userPrompt;
    const capabilityModel = provider === 'antigravity'
      ? this.getAntigravityModelId(model)
      : provider === 'litellm'
      ? model.replace(/^litellm\//, '')
      // 'ninerouter' falls through on purpose, for the same reason 'openrouter'
      // does below — and an earlier version of this had it exactly backwards.
      // Pre-stripping `ninerouter/` is what makes ROUTING_PREFIX_RE STOP
      // matching, so the vendor segment survives and the id resolves as
      // something else entirely:
      //
      //   ninerouter/qwen/qwen3-8b   whole -> qwen3-8b      -> 128k ctx (cloud)
      //                           stripped -> qwen/qwen3-8b ->   8k ctx (local-small)
      //
      // requestBuilder sizes the prompt against the WHOLE id, so the two
      // disagreed by 16x and this function then threw CONTEXT_TOO_LARGE on a
      // prompt just declared legal. It also set isGatewayRouted=false, which
      // disables the guard in modelCapabilities added because
      // `litellm/qwen/qwen2.5-vl-72b` was being claimed by Groq's tables.
      : provider === 'nvidia_nim'
        ? model.replace(/^nvidia_nim\//, '')
        // 'openrouter' falls through on purpose: getModelCapabilities strips two
        // segments itself, so the FULL id resolves to a bare name it knows.
        // Pre-stripping here would leave `anthropic/claude-sonnet-5` unresolved.
        : model;
    const directCapabilities = getModelCapabilities(capabilityModel, provider === 'ollama');
    const directInputTokens = estimateTokens(request.systemPrompt) + estimateTokens(directUserPrompt);
    if (directInputTokens + directCapabilities.outputBudgetTokens > directCapabilities.maxContextTokens) {
      throw new DirectAssistError(
        'CONTEXT_TOO_LARGE',
        'The Direct Assist request exceeds the selected model context limit.',
      );
    }
    // Backstop for the sizing in requestBuilder and the ladder filter: the
    // Natively API keeps only the start of a longer message, which would drop
    // the CURRENT REQUEST at its end (#795).
    if (provider === 'natively' && directUserPrompt.length > NATIVELY_API_MESSAGE_CHAR_CAP) {
      throw new DirectAssistError(
        'CONTEXT_TOO_LARGE',
        'The Direct Assist request exceeds the Natively API message limit.',
      );
    }

    // Every branch yields from one exact adapter and returns. There is no
    // provider race, model ladder or cross-provider recovery below this point.
    switch (provider) {
      case 'natively':
        yield* this.streamWithNatively(
          directUserPrompt,
          request.systemPrompt,
          imagePaths,
          abortSignal,
          imagePaths.length
            ? DIRECT_ASSIST_VISION_CONNECT_TIMEOUT_MS
            : DIRECT_ASSIST_CONNECT_TIMEOUT_MS,
          true,
        );
        return;
      case 'gemini':
        yield* this.streamWithGeminiModel(directUserPrompt, model, imagePaths, request.systemPrompt, abortSignal);
        return;
      case 'openai':
        if (imagePaths.length) {
          yield* this.streamWithOpenaiMultimodal(directUserPrompt, imagePaths, request.systemPrompt, model, abortSignal);
        } else {
          yield* this.streamWithOpenai(directUserPrompt, request.systemPrompt, model, abortSignal);
        }
        return;
      case 'claude':
        if (imagePaths.length) {
          yield* this.streamWithClaudeMultimodal(directUserPrompt, imagePaths, request.systemPrompt, model, abortSignal);
        } else {
          yield* this.streamWithClaude(directUserPrompt, request.systemPrompt, model, abortSignal);
        }
        return;
      case 'groq':
        if (imagePaths.length) {
          yield* this.streamWithGroqMultimodal(directUserPrompt, imagePaths, request.systemPrompt, abortSignal, model);
        } else {
          yield* this.streamWithGroq(directUserPrompt, model, request.systemPrompt, abortSignal, true);
        }
        return;
      case 'deepseek':
        yield* this.streamWithDeepseek(directUserPrompt, request.systemPrompt, model, abortSignal, imagePaths);
        return;
      case 'nvidia_nim':
        yield* this.streamWithNvidiaNim(directUserPrompt, request.systemPrompt, imagePaths, abortSignal, model);
        return;
      case 'openrouter':
        // `model` is still prefixed; streamWithOpenRouter strips exactly the one
        // `openrouter/` segment to get OpenRouter's own wire id.
        yield* this.streamWithOpenRouter(directUserPrompt, request.systemPrompt, imagePaths, abortSignal, model);
        return;
      case 'fluxion':
        // `model` is still prefixed; streamWithFluxion strips the one `fluxion/`
        // segment. For Fluxion that single strip yields BOTH the wire id and the
        // capability id, because its ids are bare — the opposite of OpenRouter,
        // which needs one strip for the wire and two for capabilities.
        yield* this.streamWithFluxion(directUserPrompt, request.systemPrompt, imagePaths, abortSignal, model);
        return;
      case 'agentrouter':
        // `model` is still prefixed; streamWithAgentRouter strips the one
        // `agentrouter/` segment (bare ids, Fluxion's shape) and picks the
        // protocol from what is left.
        yield* this.streamWithAgentRouter(directUserPrompt, request.systemPrompt, imagePaths, abortSignal, model);
        return;
      case 'litellm':
        yield* this.streamWithLiteLLM(directUserPrompt, request.systemPrompt, imagePaths, abortSignal, model);
        return;
      case 'ninerouter':
        // `model` is still prefixed; streamWithNinerouter strips the one
        // `ninerouter/` segment to get the instance's own wire id.
        yield* this.streamWithNinerouter(directUserPrompt, request.systemPrompt, imagePaths, abortSignal, model);
        return;
      case 'opencode':
        // `model` is still prefixed. The streamer strips one segment, resolves
        // the protocol from the catalogue, and dispatches to the right adapter.
        yield* this.streamWithOpencode(directUserPrompt, request.systemPrompt, imagePaths, abortSignal, model);
        return;
      case 'ollama':
        yield* this.streamWithOllama(directUserPrompt, undefined, request.systemPrompt, imagePaths, abortSignal, model, true);
        return;
      case 'codex-cli':
        if (!this.isCodexAvailable()) throw new Error(this.getCodexSelectionAuthError() || 'Codex CLI provider not configured');
        yield* this.streamWithCodexCli(directUserPrompt, request.systemPrompt, false, imagePaths, abortSignal, model);
        return;
      case 'antigravity':
        yield* this.streamWithAntigravity(directUserPrompt, request.systemPrompt, imagePaths, abortSignal, model, true);
        return;
      case 'custom':
        if (!custom) throw new Error('Custom provider not configured');
        if (this.isLocalOnlyMode && !customProviderIsLocal(custom)) {
          throw new Error('Cloud providers disabled in local-only mode');
        }
        yield* this.streamWithCustom(directUserPrompt, undefined, imagePaths, request.systemPrompt, abortSignal, custom, true, directProviderIsLocal);
        return;
      case 'curl':
        if (!curl) throw new Error('cURL provider not configured');
        if (this.isLocalOnlyMode && !customProviderIsLocal(curl)) {
          throw new Error('Cloud providers disabled in local-only mode');
        }
        yield* this.streamWithDirectCurl(curl, directUserPrompt, request.systemPrompt, imagePaths, abortSignal);
        return;
      default: {
        const exhaustive: never = provider;
        throw new DirectAssistError('MODEL_UNAVAILABLE', `No Direct Assist adapter exists for ${exhaustive}.`);
      }
    }
  }

  /**
   * Human-readable label for the active model. Prefer this for UI rendering
   * and never compare the result to option IDs (use {@link getCurrentModelId}).
   */
  public getCurrentModelDisplayName(): string {
    if (!this.useOllama && !this.customProvider && !this.activeCurlProvider && this.isAntigravityModel(this.currentModelId)) {
      return `${this.getAntigravityModelId(this.currentModelId)} (Antigravity)`;
    }
    // Gateways return their wire id rather than the routed one: a UI label that
    // reads `opencode/claude-sonnet-5` is plumbing, not a model name.
    if (!this.useOllama && !this.customProvider && !this.activeCurlProvider && this.isOpencodeModel(this.currentModelId)) {
      return this.opencodeWireModel(this.currentModelId);
    }
    if (this.customProvider) return this.customProvider.name;
    if (this.activeCurlProvider) return this.activeCurlProvider.id;
    return this.useOllama ? this.ollamaModel : this.currentModelId;
  }

  public getPromptTier(): PromptTier {
    return selectPromptTier(this.getCurrentModel(), this.useOllama);
  }

  /**
   * Resolve the system prompt to send to a local (Ollama) provider. For local
   * models on the 'tiny' tier (sub-7B / unknown size), the full HARD_SYSTEM_PROMPT
   * + mode/policy injections consume too much of the model's context budget and
   * slow first-token well past the live-deadline budget. This swaps in
   * TINY_SYSTEM_PROMPT (~800 chars) which is what the live copilot was designed
   * to use for these models. Custom modes / persona / doc-grounded overrides
   * passed in are preserved — they're appended to the tier-appropriate base.
   *
   * Non-Ollama callers get `systemPrompt` returned unchanged.
   */
  public resolveLocalSystemPrompt(systemPrompt?: string): string {
    if (!this.useOllama) return systemPrompt ?? HARD_SYSTEM_PROMPT;
    const tier = selectPromptTier(this.getCurrentModel(), true);
    // Prompt System v2: a v2-composed cloud prompt downgrades to the v2 LOCAL
    // composition of the SAME mode+action (small core, same contracts) instead
    // of being concatenated onto TINY_SYSTEM_PROMPT — which would stack two
    // competing cores. Never throws; falls through to legacy on any error.
    try {
      const { getV2PromptDescriptor, buildSystemPromptV2, carriesV2Core } = require('./llm/promptSystemV2');
      // Every call site hands this the prompt AFTER injectLanguageInstruction,
      // and the registry lookup is an exact match, so it never matched and a
      // v2 prompt got TINY_SYSTEM_PROMPT stacked in front of it (2026-09-29).
      const suffix = systemPrompt ? this.buildLanguageInstructionSuffix() : '';
      const bare = systemPrompt && suffix && systemPrompt.endsWith(suffix)
        ? systemPrompt.slice(0, -suffix.length) : systemPrompt;
      const desc = bare ? getV2PromptDescriptor(bare) : null;
      if (desc) {
        return tier === 'tiny'
          ? `${buildSystemPromptV2({ ...desc, tier: 'local' })}${bare !== systemPrompt ? suffix : ''}`
          : systemPrompt as string;
      }
      // A V3 composition already carries its persona's core (composed for the
      // local tier upstream). Prepending the legacy tiny base would stack two
      // cores, and that base asks behavioral answers for "a specific" personal
      // example — the invention every other layer forbids.
      if (carriesV2Core(bare)) return systemPrompt as string;
    } catch { /* legacy resolution below */ }
    const base = tier === 'tiny' ? TINY_SYSTEM_PROMPT : HARD_SYSTEM_PROMPT;
    // If the caller already provided a non-empty, non-universal prompt, keep it.
    // This preserves explicit mode/custom-mode/policy injections — the previous
    // behavior was to *replace* HARD_SYSTEM_PROMPT with these. We preserve that
    // for 'full' tier only (which is what the original code intended) and
    // concatenate with the tiny base for 'tiny' tier to keep the override's
    // intent visible without doubling context cost.
    if (systemPrompt && systemPrompt !== HARD_SYSTEM_PROMPT && systemPrompt !== TINY_SYSTEM_PROMPT) {
      return tier === 'tiny' ? `${base}\n\n${systemPrompt}` : systemPrompt;
    }
    return base;
  }

  public getCapabilities(): ModelCapabilities {
    const caps = (!this.useOllama && !this.customProvider && !this.activeCurlProvider && this.isAntigravityModel(this.currentModelId))
      ? getModelCapabilities(this.getAntigravityModelId(this.currentModelId), false)
      : getModelCapabilities(this.getCurrentModel(), this.useOllama);
    // Tier and budgets still come from the name: callers size prompts from
    // them. Whether it reads images comes from the resolver, for the selection
    // that will actually run (2026-10-01). getCurrentModel() is a display
    // string — a custom provider's name, a cURL UUID — that no name rule can
    // classify, and it never saw Ollama's or 9Router's own answers.
    let supportsImages = caps.supportsImages;
    try {
      supportsImages = readsImages(this.visionVerdict(this.getDirectAssistSelection()), false);
    } catch {
      // No usable selection (nothing selected, or no adapter for this id): keep the name answer.
    }
    return { ...caps, supportsImages };
  }

  /**
   * Get the Gemini client for mode-specific LLMs
   * Used by AnswerLLM, AssistLLM, FollowUpLLM, RecapLLM
   * RETURNS A PROXY client that handles retries and fallbacks transparently
   */
  public getGeminiClient(): GoogleGenAI | null {
    if (!this.client) return null;
    return this.createRobustClient(this.client);
  }

  /**
   * Get the Groq client for mode-specific LLMs
   */
  public getGroqClient(): Groq | null {
    return this.groqClient;
  }

  /**
   * Check if Groq is available
   */
  public hasGroq(): boolean {
    return this.groqClient !== null;
  }

  /**
   * Get the OpenAI client for mode-specific LLMs
   */
  public getOpenaiClient(): OpenAI | null {
    return this.openaiClient;
  }

  /**
   * Get the Claude client for mode-specific LLMs
   */
  public getClaudeClient(): Anthropic | null {
    return this.claudeClient;
  }

  /**
   * Check if OpenAI is available
   */
  public hasOpenai(): boolean {
    return this.openaiClient !== null;
  }

  /**
   * Check if Claude is available
   */
  public hasClaude(): boolean {
    return this.claudeClient !== null;
  }

  /**
   * Get the DeepSeek client (OpenAI SDK with custom baseURL) for mode-specific LLMs.
   */
  public getDeepseekClient(): OpenAI | null {
    return this.deepseekClient;
  }

  /**
   * Check if DeepSeek is available.
   */
  public hasDeepseek(): boolean {
    return this.deepseekClient !== null;
  }

  /**
   * Stream with Groq using a specific prompt, with Gemini fallback
   * Used by mode-specific LLMs (RecapLLM, FollowUpLLM, WhatToAnswerLLM)
   * @param groqMessage - Message with Groq-optimized prompt
   * @param geminiMessage - Message with Gemini prompt (for fallback)
   * @param config - Optional temperature and max tokens
   */
  public async * streamWithGroqOrGemini(
    groqMessage: string,
    geminiMessage: string,
    config?: { temperature?: number; maxTokens?: number }
  ): AsyncGenerator<string, void, unknown> {
    // Bounded like every other PUBLIC streaming entry point (code review
    // 2026-08-12). The Groq branch already sets max_tokens, but the Gemini
    // fallback delegates to streamWithGeminiModel with no output bound at all.
    // This method currently has no callers — the doc comment above claiming
    // RecapLLM/FollowUpLLM/WhatToAnswerLLM use it is stale — but it is public,
    // so it is bounded rather than left as a trap for the next caller.
    yield* this.capOutput(
      this._streamWithGroqOrGeminiInner(groqMessage, geminiMessage, config),
      { chars: 0 },
      'streamWithGroqOrGemini',
    );
  }

  private async * _streamWithGroqOrGeminiInner(
    groqMessage: string,
    geminiMessage: string,
    config?: { temperature?: number; maxTokens?: number }
  ): AsyncGenerator<string, void, unknown> {
    const temperature = config?.temperature ?? 0.3;
    const maxTokens = config?.maxTokens ?? 8192;

    // Try Groq first if available
    if (this.groqClient) {
      try {
        console.log(`[LLMHelper] 🚀 Mode-specific Groq stream starting...`);
        await this.rateLimiters.groq.acquire();
        const stream = await this.createGroqCompletion({
          model: GROQ_MODEL,
          messages: [{ role: "user", content: groqMessage }],
          stream: true,
          temperature: temperature,
          max_tokens: maxTokens,
        });

        for await (const chunk of stream) {
          const content = chunk.choices[0]?.delta?.content;
          if (content) {
            yield content;
          }
        }
        console.log(`[LLMHelper] ✅ Mode-specific Groq stream completed`);
        return; // Success - done
      } catch (err: any) {
        console.warn(`[LLMHelper] ⚠️ Groq mode-specific failed: ${err.message}, falling back to Gemini`);
      }
    }

    // Fallback to Gemini
    if (this.client) {
      console.log(`[LLMHelper] 🔄 Falling back to Gemini for mode-specific request...`);
      yield* this.streamWithGeminiModel(geminiMessage, GEMINI_FLASH_MODEL);
    } else {
      throw new Error("No LLM provider available");
    }
  }

  /**
   * Creates a proxy around the real Gemini client to intercept generation calls
   * and apply robust retry/fallback logic without modifying consumer code.
   */
  private createRobustClient(realClient: GoogleGenAI): GoogleGenAI {
    // We proxy the 'models' property to intercept 'generateContent'
    const modelsProxy = new Proxy(realClient.models, {
      get: (target, prop, receiver) => {
        if (prop === 'generateContent') {
          return async (args: any) => {
            return this.generateWithFallback(realClient, args);
          };
        }
        return Reflect.get(target, prop, receiver);
      }
    });

    // We proxy the client itself to return our modelsProxy
    return new Proxy(realClient, {
      get: (target, prop, receiver) => {
        if (prop === 'models') {
          return modelsProxy;
        }
        return Reflect.get(target, prop, receiver);
      }
    });
  }

  /**
   * ROBUST GENERATION STRATEGY (SPECULATIVE PARALLEL EXECUTION)
   * 1. Attempt with original model (Flash).
   * 2. If it fails/empties:
   *    - IMMEDIATELY launch two requests in parallel:
   *      a) Retry Flash (Attempt 2)
   *      b) Start Pro (Backup)
   * 3. Return whichever finishes successfully first (prioritizing Flash if both fast).
   * 4. If both fail, try Flash one last time (Attempt 3).
   * 5. If that fails, throw error.
   */
  private async generateWithFallback(client: GoogleGenAI, args: any): Promise<any> {
    const originalModel = args.model;

    // Helper to check for valid content
    const isValidResponse = (response: any) => {
      const candidate = response.candidates?.[0];
      if (!candidate) return false;
      // Check for text content
      if (response.text && response.text.trim().length > 0) return true;
      if (candidate.content?.parts?.[0]?.text && candidate.content.parts[0].text.trim().length > 0) return true;
      if (typeof candidate.content === 'string' && candidate.content.trim().length > 0) return true;
      return false;
    };

    const captureGemini = (request: any) => {
      require('./llm/providerPayloadCapture').captureProviderPayload({
        provider: 'gemini', classification: 'sdk_request_object_before_serialization', payload: request,
      });
    };

    // 1. Initial Attempt (Flash)
    try {
      await this.rateLimiters.gemini.acquire();
      const initialRequest = { ...args, model: originalModel };
      captureGemini(initialRequest);
      const response = await client.models.generateContent(initialRequest);
      if (isValidResponse(response)) return response;
      console.warn(`[LLMHelper] Initial ${originalModel} call returned empty/invalid response.`);
    } catch (error: any) {
      console.warn(`[LLMHelper] Initial ${originalModel} call failed: ${error.message}`);
    }

    console.log(`[LLMHelper] 🚀 Triggering Speculative Parallel Retry (Flash + Pro)...`);

    // 2. Parallel Execution (Retry Flash vs Pro)
    // We create promises for both but treat them carefully
    const flashRetryPromise = (async () => {
      // Small delay before retry to let system settle? No, user said "immediately"
      try {
        await this.rateLimiters.gemini.acquire();
        const retryRequest = { ...args, model: originalModel };
        captureGemini(retryRequest);
        const res = await client.models.generateContent(retryRequest);
        if (isValidResponse(res)) return { type: 'flash', res };
        throw new Error("Empty Flash Response");
      } catch (e) { throw e; }
    })();

    const proBackupPromise = (async () => {
      try {
        // Pro might be slower, but it's the robust backup
        await this.rateLimiters.gemini.acquire();
        const proRequest = { ...args, model: GEMINI_PRO_MODEL };
        captureGemini(proRequest);
        const res = await client.models.generateContent(proRequest);
        if (isValidResponse(res)) return { type: 'pro', res };
        throw new Error("Empty Pro Response");
      } catch (e) { throw e; }
    })();

    // 3. Race / Fallback Logic
    try {
      // We want Flash if it succeeds, but will accept Pro if Flash fails
      // If Flash finishes first and success -> return Flash
      // If Pro finishes first -> wait for Flash? Or return Pro?
      // User said: "if the gemini 3 flash again fails the gemini 3 pro response can be immediatly displayed"
      // This implies we prioritize Flash's *result*, but if Flash fails, we want Pro.

      // We use Promise.any to get the first *successful* result
      const winner = await Promise.any([flashRetryPromise, proBackupPromise]);
      console.log(`[LLMHelper] Parallel race won by: ${winner.type}`);
      return winner.res;

    } catch (aggregateError) {
      console.warn(`[LLMHelper] Both parallel retry attempts failed.`);
    }

    // 4. Last Resort: Flash Final Retry
    console.log(`[LLMHelper] ⚠️ All parallel attempts failed. Trying Flash one last time...`);
    try {
      const finalRequest = { ...args, model: originalModel };
      captureGemini(finalRequest);
      return await client.models.generateContent(finalRequest);
    } catch (finalError) {
      console.error(`[LLMHelper] Final retry failed.`);
      throw finalError;
    }
  }

  private async withTimeout<T>(promise: Promise<T>, timeoutMs: number, operationName: string): Promise<T> {
    let timeoutHandle: NodeJS.Timeout;
    const timeoutPromise = new Promise<T>((_, reject) => {
      timeoutHandle = setTimeout(() => reject(new Error(`${operationName} timed out after ${timeoutMs}ms`)), timeoutMs);
    });

    // Suppress unhandled-rejection if the original promise settles after the timeout wins the race
    promise.catch(() => { });

    // Cleared however the race ends: a rejected call used to leave the timer
    // armed for the full timeoutMs (a failed notes rung kept 120 s alive).
    return Promise.race([promise, timeoutPromise]).finally(() => clearTimeout(timeoutHandle!));
  }

  /**
   * Robust Meeting Summary Generation (order: see orderNotesRungs).
   *   1. The user's own models with >= 64k input AND output
   *   2. Natively API (first instead when Natively is the Active Model)
   *   3. Every other own model: custom / cURL endpoints, Groq, Ollama, unknown
   *      gateway models (Evin, 2026-12-09: a last resort, so a long meeting
   *      does not overflow them)
   */
  /**
   * The selected model's own provider, for plain text generation without the
   * live-answer machinery (mode and profile injection, answer plans) that
   * chatWithGemini and streamChat add. Same provider order as chatWithGemini.
   * null when the selected model is not one of these: Gemini, Natively, Groq,
   * Ollama and custom providers have their own rungs where this is used.
   */
  private selectedModelTextCall(): { name: string; run: (user: string, system: string) => Promise<string> } | null {
    const m = this.currentModelId;
    if (!m || this.useOllama || this.customProvider || this.activeCurlProvider) return null;
    if (this.isOpenAiModel(m) && this.openaiClient) return { name: 'OpenAI', run: (u, sys) => this.generateWithOpenai(u, sys) };
    if (this.isClaudeModel(m) && this.claudeClient) return { name: 'Claude', run: (u, sys) => this.generateWithClaude(u, sys) };
    if (this.isDeepseekModel(m) && this.deepseekClient) return { name: 'DeepSeek', run: (u, sys) => this.generateWithDeepseek(u, sys) };
    if (this.isLiteLLMModel(m) && this.litellmClient) return { name: 'LiteLLM', run: (u, sys) => this.generateWithLiteLLM(u, sys) };
    if (this.isNvidiaNimModel(m) && this.nvidiaNimClient) return { name: 'NVIDIA NIM', run: (u, sys) => this.generateWithNvidiaNim(u, sys) };
    if (this.isNinerouterModel(m) && this.ninerouterClient) return { name: '9Router', run: (u, sys) => this.generateWithNinerouter(u, sys) };
    if (this.isOpenRouterModel(m) && this.openrouterClient) return { name: 'OpenRouter', run: (u, sys) => this.generateWithOpenRouter(u, sys) };
    if (this.isFluxionModel(m) && this.hasFluxionCredential()) return { name: 'Sidrune', run: (u, sys) => this.generateWithFluxion(u, sys) };
    if (this.isAgentRouterModel(m) && this.hasAgentRouterCredential()) return { name: 'AgentRouter', run: (u, sys) => this.generateWithAgentRouter(u, sys) };
    return null;
  }

  /**
   * The structured ladder's last rung (2026-12-07): the selected model on its
   * own provider, when that provider has no rung of its own above. OpenCode
   * and Groq are checked here because selectedModelTextCall does not cover
   * them. null when the selected model's provider already has a rung or no key.
   */
  private structuredSelectedModelRung(message: string, existing: string[]): { name: string; execute: () => Promise<string> } | null {
    const m = this.currentModelId;
    // An Ollama / custom / cURL pick leaves a stale id: it does not name the
    // selected model, so it seats no rung (as selectedModelTextCall refuses).
    if (!m || this.ownEndpointSelected()) return null;
    if (this.isOpencodeModel(m) && this.hasOpencodeCredential()) {
      return { name: `OpenCode (${m})`, execute: () => this.generateWithOpencode(message) };
    }
    if (this.isGroqModel(m) && this.groqClient) {
      return { name: `Groq (${m})`, execute: () => this.generateWithGroq(message, m) };
    }
    const sel = this.selectedModelTextCall();
    if (!sel) return null;
    // OpenAI, Claude, DeepSeek and AgentRouter already have rungs above.
    if (existing.some((n) => n.startsWith(sel.name))) return null;
    if (['OpenAI', 'Claude', 'DeepSeek', 'AgentRouter'].includes(sel.name)) return null;
    return { name: `${sel.name} (${m})`, execute: () => sel.run(message, '') };
  }

  /**
   * The limits the notes chain judges a model by (notesModelLimits.ts): what
   * LiteLLM or 9Router reported for it when they reported both numbers,
   * otherwise the documented figures, otherwise null (never qualifies).
   */
  private notesModelLimitsFor(modelId: string | null | undefined): ModelLimits | null {
    const m = modelId || '';
    if (m.startsWith('litellm/')) {
      return resolveModelLimits(m, { input: this.litellmInputCapFor(m), output: this.litellmModelBudgets.get(m.replace('litellm/', '')) });
    }
    if (m.startsWith('ninerouter/')) {
      return resolveModelLimits(m, { input: this.ninerouterInputCapFor(m), output: this.ninerouterModelBudgets.get(m.replace('ninerouter/', '')) });
    }
    if (this.isDeepseekModel(m)) return resolveModelLimits(deepseekWireModel(m));
    return resolveModelLimits(m);
  }

  /** The model a keyTextCalls entry sends to (the same choice its generateWith* makes). */
  private keyTextCallModel(name: string): string {
    const m = this.cloudSelectionId();
    if (name === 'DeepSeek') return this.isDeepseekModel(m) ? m : DEEPSEEK_MODEL;
    if (name === 'OpenAI') return this.isOpenAiModel(m) ? m : OPENAI_MODEL;
    if (name === 'Claude') return this.isClaudeModel(m) ? m : CLAUDE_MODEL;
    return '';
  }

  /** Direct-key providers usable as a last cloud fallback, each on its default model. */
  private keyTextCalls(): Array<{ name: string; run: (user: string, system: string) => Promise<string> }> {
    const calls: Array<{ name: string; run: (user: string, system: string) => Promise<string> }> = [];
    if (this.deepseekClient) calls.push({ name: 'DeepSeek', run: (u, sys) => this.generateWithDeepseek(u, sys) });
    if (this.openaiClient) calls.push({ name: 'OpenAI', run: (u, sys) => this.generateWithOpenai(u, sys) });
    if (this.claudeClient) calls.push({ name: 'Claude', run: (u, sys) => this.generateWithClaude(u, sys) });
    return calls;
  }

  /**
   * Tokens of transcript one notes extraction call should carry, or undefined
   * for the chunker's standard size (2026-12-13, discussion #840).
   *
   * A larger chunk only when one of the user's own models that can take a long
   * meeting will run ahead of Natively (the first group orderNotesRungs makes):
   * then a typical meeting is two extraction calls instead of three. Natively-led
   * notes keep the standard chunk, because the Natively API routes an extraction
   * request by its size and its routing was measured at that size; so do the
   * small and unknown models (Ollama, a custom endpoint, Groq).
   *
   * The rungs listed here are the ones generateMeetingSummary gives limits to;
   * a new qualifying rung there needs a line here (pinned by
   * NotesFewerCalls2026_12_13.test.mjs).
   */
  public notesChunkTargetTokens(): number | undefined {
    if (this.hasNatively() && this.nativelyIsActiveModel()) return undefined;
    const now = Date.now();
    const selected = this.selectedModelTextCall();
    const ownCapable: Array<{ name: string; limits: ModelLimits | null }> = [];
    if (this.isCodexAvailable()) ownCapable.push({ name: 'Codex CLI', limits: resolveModelLimits(this.getSelectedCodexCliModel()) });
    const antigravityModel = this.antigravityFallbackModel();
    if (antigravityModel) ownCapable.push({ name: `Antigravity (${antigravityModel})`, limits: resolveModelLimits(antigravityModel) });
    if (selected) ownCapable.push({ name: selected.name, limits: this.notesModelLimitsFor(this.currentModelId) });
    // Same guard as generateMeetingSummary's OpenCode rung: behind an Ollama /
    // custom / cURL pick the id is stale and seats no rung there.
    else if (!this.ownEndpointSelected() && this.isOpencodeModel(this.currentModelId) && this.hasOpencodeCredential()) ownCapable.push({ name: 'OpenCode', limits: this.notesModelLimitsFor(this.currentModelId) });
    if (this.client) ownCapable.push({ name: 'Gemini', limits: resolveModelLimits(GEMINI_FLASH_LITE_MODEL) });
    for (const call of this.keyTextCalls()) {
      if (call.name !== selected?.name) ownCapable.push({ name: call.name, limits: this.notesModelLimitsFor(this.keyTextCallModel(call.name)) });
    }
    const leads = ownCapable.some((rung) => {
      const failedAt = this.notesFailures().get(rung.name);
      return qualifiesForNotes(rung.limits) && !(failedAt !== undefined && now - failedAt < NOTES_RUNG_FAILURE_MEMORY_MS);
    });
    return leads ? NOTES_OWN_MODEL_CHUNK_TOKENS : undefined;
  }

  public async generateMeetingSummary(systemPrompt: string, context: string, groqSystemPrompt?: string, opts?: MeetingSummaryCallOpts): Promise<string> {
    console.log(`[LLMHelper] generateMeetingSummary called. Context length: ${context.length}`);
    // Short-circuit on empty/whitespace context. With no transcript content to
    // summarise, the provider fallback chain (Natively → Codex → Groq → Gemini
    // Flash-Lite → Flash → Pro) burns up to ~10 minutes of wall-clock time on retries
    // for a result that will be discarded by the caller anyway. The caller
    // (MeetingPersistence) already checks `transcript.length > 2` before using
    // the summary, but the title-generation call site does NOT — so this guard
    // is the load-bearing one.
    if (!context || context.trim().length === 0) {
      console.log('[LLMHelper] Empty context — skipping summary generation.');
      return '';
    }
    const summaryDeniedScopes = getDeniedDataScopes(['post_call_summary'], this.getProviderScopePolicy());
    if (summaryDeniedScopes.includes('post_call_summary')) {
      const ollamaAvailable = this.useOllama && await this.ensureOllamaModelSelected();
      this.logScopeFallback('post_call_summary', ollamaAvailable ? 'routing' : 'omitting');
      if (ollamaAvailable) {
        return this.processResponse(await this.callOllama(`Context:\n${context}`, undefined, systemPrompt));
      }
      context = '';
    }

    // Helper: Estimate tokens (crude approximation: 4 chars = 1 token)
    const estimateTokens = (text: string) => Math.ceil(text.length / 4);
    const tokenCount = estimateTokens(context);
    console.log(`[LLMHelper] Estimated tokens: ${tokenCount}`);

    const contents = [{ text: `${systemPrompt}\n\nCONTEXT:\n${context}` }];

    // The chain, as a list (2026-12-09). Each rung carries the limits of the
    // model it calls; orderNotesRungs runs the user's own models that can take
    // a long meeting (>= 64k in AND out, notesModelLimits.ts) first, then
    // Natively, then every other own model as a last resort, so a too-small or
    // unknown model (Ollama, a local custom endpoint, Groq's 16k-output model)
    // never writes notes while a bigger one or Natively could, and nobody who
    // gets notes today loses them. Natively stays first when it is the Active
    // Model. Each rung returns the summary, or null to fall through.
    type NotesRung = { name: string; limits: ModelLimits | null; demoted?: boolean; run: (ctx: { aheadOfNatively: boolean }) => Promise<string | null> };
    const own: NotesRung[] = [];
    // The error the running rung failed with, so only a real provider failure
    // marks it failed (not a caller's short budget or a policy refusal).
    let notesRungError: unknown = undefined;
    // A caller's budget (Shorten 12 s, speaker names 20 s, chunks 20-30 s)
    // also bounds each own rung, as it bounded the Natively rung they now run
    // ahead of.
    const callerBudgetMs = opts?.timeoutMs ? opts.timeoutMs + 5000 : undefined;

    // ATTEMPT 0: Custom Provider / cURL endpoint (the user's own endpoint).
    // Its limits are unknown, so it is a last-resort rung for notes.
    if (this.customProvider || this.activeCurlProvider) {
      own.push({ name: 'Custom provider', limits: null, run: async () => {
          try {
            console.log(`[LLMHelper] Attempting custom provider for summary...`);
            // Collect the async generator into a Promise so withTimeout works.
            // ignoreKnowledgeMode=true: meeting summaries must never go through the
            // profile/knowledge intercept — it would corrupt the output.
            // streamChatLongForm, not streamChat: the live output cap is sized for
            // what_to_answer answers (p100 2530 chars) and silently truncated long
            // summaries, which then passed the length check below and were
            // persisted as complete. `outcome` also lets that be DETECTED rather
            // than inferred from the text.
            const { stream, outcome } = this.streamChatLongForm(`Context:\n${context}`, undefined, undefined, systemPrompt, true);
            const collectChunks = async (): Promise<string> => {
              let result = '';
              for await (const chunk of stream) {
                result += chunk;
              }
              return result;
            };
            const text = await this.withTimeout(collectChunks(), callerBudgetMs ?? 60000, 'Custom Provider Summary');
            // The stream turns a failed endpoint into a chat sentence ("Error:
            // Custom Provider returned HTTP 503") rather than throwing. Taken as
            // notes it became the meeting's summary and title; it is a failure.
            if (isProviderErrorProse(text)) {
              const status = Number(/HTTP (\d{3})/.exec(text)?.[1]) || undefined;
              throw Object.assign(new Error(status ? `Custom Provider HTTP ${status}` : text.trim().slice(0, 120)), { status });
            }
            if (outcome.truncated) {
              // Do not persist an incomplete summary as the meeting's summary, and
              // do not silently swap the user's chosen provider either — fall to
              // the next ATTEMPT the same way any other failure here does.
              console.warn(`[LLMHelper] ⚠️ Custom provider summary stopped early (${outcome.reason}) — falling back rather than saving a partial summary.`);
            } else if (text.trim().length > 0) {
              console.log(`[LLMHelper] ✅ Custom provider summary generated successfully.`);
              return this.processResponse(text);
            }
          } catch (e: any) {
            notesRungError = e;
            console.warn(`[LLMHelper] ⚠️ Custom provider summary failed: ${e.message}. Falling back...`);
          }
        return null;
      } });
    }

    // Natively API. Inner fetch timeout: caller's timeoutMs, default
    // NATIVELY_LONG_TEXT_TIMEOUT_MS. Outer safety net: timeoutMs + 5s — the
    // extra slack covers JSON parsing and any overhead after the fetch
    // resolves, mirroring the headroom generateWithNatively's own
    // OVERALL_DEADLINE_MS gives the body read. The default was
    // generateWithNatively's 8 s, which hung up on a long summary the server
    // was still writing (it allows a JSON DeepSeek answer 30 s).
    const nativelyRung: NotesRung | null = this.hasNatively() ? { name: 'Natively API', limits: null, run: async () => {
          try {
            console.log(`[LLMHelper] Attempting Natively API for summary...`);
            const nativelySummaryTimeoutMs = opts?.timeoutMs || NATIVELY_LONG_TEXT_TIMEOUT_MS;
            const text = await this.withTimeout(
              this.generateWithNatively(`Context:\n${context}`, systemPrompt, undefined, {
                ...(opts?.purpose ? { purpose: opts.purpose } : {}),
                timeoutMs: nativelySummaryTimeoutMs,
              }),
              nativelySummaryTimeoutMs + 5000,
              'Natively Summary'
            );
            if (text.trim().length > 0) {
              console.log(`[LLMHelper] ✅ Natively API summary generated successfully.`);
              return this.processResponse(text);
            }
          } catch (e: any) {
            notesRungError = e;
            console.warn(`[LLMHelper] ⚠️ Natively API summary failed: ${e.message}. Falling back...`);
          }
      return null;
    } } : null;

    // Codex CLI (enabled and signed in — text-only path).
    if (this.isCodexAvailable()) {
      own.push({ name: 'Codex CLI', limits: resolveModelLimits(this.getSelectedCodexCliModel()), run: async () => {
          console.log(`[LLMHelper] Attempting Codex CLI for summary...`);
          try {
            const text = await this.withTimeout(
              this.generateWithCodexCli(`Context:\n${context}`, systemPrompt),
              callerBudgetMs ?? Math.max(this.codexCliConfig.timeoutMs, 60000),
              'Codex CLI Summary'
            );
            if (text.trim().length > 0) {
              console.log(`[LLMHelper] ✅ Codex CLI summary generated successfully.`);
              return this.processResponse(text);
            }
          } catch (e: any) {
            notesRungError = e;
            console.warn(`[LLMHelper] ⚠️ Codex CLI summary failed: ${e.message}. Falling back...`);
          }
        return null;
      } });
    }

    // Antigravity (signed in). Beside Codex CLI, the chain's other OAuth
    // provider; before this rung a user whose only working provider was
    // Antigravity got no meeting summary once Natively and Codex were
    // unavailable. Consumes the streaming generator: AntigravityService only
    // exposes stream().
    const antigravitySummaryModel = this.antigravityFallbackModel();
    const antigravityLimits = antigravitySummaryModel ? resolveModelLimits(antigravitySummaryModel) : null;
    if (antigravitySummaryModel) {
      own.push({ name: `Antigravity (${antigravitySummaryModel})`, limits: antigravityLimits, run: async () => {
          console.log(`[LLMHelper] Attempting Antigravity for summary...`);
          // withTimeout only RACES: when the timer wins, the loser keeps running.
          // stream() honours input.signal, so an abort is what actually stops the
          // HTTP stream — without it a timed-out summary kept streaming to
          // completion with nothing consuming it, holding the socket and spending
          // output tokens on a request whose result had already been discarded.
          // Aborted in `finally`, so the success path tears it down too.
          const antigravityAbort = new AbortController();
          try {
            const text = await this.withTimeout(
              (async () => {
                let out = '';
                for await (const chunk of this.streamWithAntigravity(
                  `Context:\n${context}`, systemPrompt, undefined, antigravityAbort.signal,
                  `antigravity:${antigravitySummaryModel}`, false,
                  // The model's own output budget, not the general 4,000: a
                  // notes rung qualifies on >= 64k output and may use it.
                  antigravityLimits ? Math.min(antigravityLimits.output, MAX_OUTPUT_TOKENS) : undefined,
                )) out += chunk;
                return out;
              })(),
              callerBudgetMs ?? 120000, // up to 65,536 tokens of output
              'Antigravity Summary',
            );
            if (text.trim().length > 0) {
              console.log(`[LLMHelper] ✅ Antigravity summary generated successfully.`);
              return this.processResponse(text);
            }
          } catch (e: any) {
            notesRungError = e;
            console.warn(`[LLMHelper] ⚠️ Antigravity summary failed: ${e.message}. Falling back...`);
          } finally {
            antigravityAbort.abort();
          }
        return null;
      } });
    }

    // The user's own key (2026-10-15). The chain had rungs only for Natively,
    // Codex, Antigravity, Groq, Gemini and Ollama, so a user whose only key was
    // DeepSeek (deepseek-flash is the app default), OpenAI, Claude, AgentRouter,
    // OpenRouter... got every meeting saved with its summary marked failed,
    // after Stop and after crash recovery alike (measured with DeepSeek). The
    // SELECTED model's provider is tried here, ahead of Groq and Gemini, since
    // the user chose it as they chose a custom provider above. After the Gemini
    // rungs, any other key the user has (DeepSeek, OpenAI, Claude) is a fallback.
    const tryKeySummary = async (call: { name: string; run: (user: string, system: string) => Promise<string> }): Promise<string | null> => {
      console.log(`[LLMHelper] Attempting ${call.name} for summary...`);
      try {
        const text = await this.withTimeout(
          call.run(`Context:\n${context}`, systemPrompt),
          opts?.timeoutMs ? opts.timeoutMs + 5000 : 90000,
          `${call.name} Summary`,
        );
        if (text.trim().length > 0) {
          console.log(`[LLMHelper] ✅ ${call.name} summary generated successfully.`);
          return this.processResponse(text);
        }
      } catch (e: any) {
        notesRungError = e;
        console.warn(`[LLMHelper] ⚠️ ${call.name} summary failed: ${e.message}. Falling back...`);
      }
      return null;
    };
    const selectedCall = this.selectedModelTextCall();
    if (selectedCall) {
      own.push({ name: selectedCall.name, limits: this.notesModelLimitsFor(this.currentModelId), run: () => tryKeySummary(selectedCall) });
    } else if (!this.ownEndpointSelected() && this.isOpencodeModel(this.currentModelId) && this.hasOpencodeCredential()) {
      // OpenCode had no rung here (selectedModelTextCall does not cover it),
      // so an OpenCode user's own model never wrote their notes (2026-12-09).
      // Not behind an Ollama / custom / cURL pick: the id is then stale, and a
      // big OpenCode model would write the notes ahead of the endpoint the user
      // chose, on their OpenCode credential (as selectedModelTextCall refuses).
      const opencodeCall = { name: 'OpenCode', run: (u: string, sys: string) => this.generateWithOpencode(u, sys) };
      own.push({ name: 'OpenCode', limits: this.notesModelLimitsFor(this.currentModelId), run: () => tryKeySummary(opencodeCall) });
    }

    // Groq (qwen3.8-27b: 16,384 output, so a last-resort rung).
    if (this.groqClient && tokenCount < 100000) {
      own.push({ name: 'Groq', limits: resolveModelLimits(GROQ_MODEL), run: async () => {
          console.log(`[LLMHelper] Attempting Groq for summary...`);
          try {
            const groqPrompt = groqSystemPrompt || systemPrompt;
            const response = await this.withTimeout(
              this.createGroqCompletion({
                model: GROQ_MODEL,
                messages: [
                  { role: "system", content: groqPrompt },
                  { role: "user", content: `Context:\n${context}` }
                ],
                temperature: 0.3,
                max_tokens: 8192,
                stream: false
              }),
              45000,
              "Groq Summary"
            );

            const text = stripLeadingReasoningBlock(response.choices[0]?.message?.content || "");
            if (text.trim().length > 0) {
              console.log(`[LLMHelper] ✅ Groq summary generated successfully.`);
              return this.processResponse(text);
            }
          } catch (e: any) {
            notesRungError = e;
            console.warn(`[LLMHelper] ⚠️ Groq summary failed: ${e.message}. Falling back to Gemini...`);
          }
        return null;
      } });
    } else if (tokenCount >= 100000) {
      console.log(`[LLMHelper] Context too large for Groq (${tokenCount} tokens). Skipping Groq.`);
    }

    // Gemini: Flash-Lite, then Flash, then Pro, all 1,048,576 / 65,536.
    // When it runs AHEAD of Natively, each model gets ONE attempt instead of
    // 3/3/5 with backoff: a Gemini outage then costs about 2.5 minutes before
    // Natively, not about 10. Behind Natively (or with none) it keeps them.
    if (this.client) {
      own.push({ name: 'Gemini', limits: resolveModelLimits(GEMINI_FLASH_LITE_MODEL), run: async (ctx) => {
        const geminiTries = ctx.aheadOfNatively ? 1 : 3;
        const geminiAttemptMs = (ms: number) => (callerBudgetMs ? Math.min(ms, callerBudgetMs) : ms);
        // A dead Gemini key (invalid/expired/billing) fails every model on it: one such
        // failure ends the whole Gemini cascade. Retrying it was 11 requests per call.
        let geminiKeyDead = false;

        // ATTEMPT 3: Gemini Flash-Lite (cheapest/fastest — leads the Gemini cascade).
        // 3 attempts with linear backoff before dropping to full Flash.
        if (this.client) {
          console.log(`[LLMHelper] Attempting Gemini Flash-Lite for summary...`);
          for (let attempt = 1; attempt <= geminiTries; attempt++) {
            try {
              const text = await this.withTimeout(
                this.generateContent(contents, GEMINI_FLASH_LITE_MODEL),
                geminiAttemptMs(45000),
                `Gemini Flash-Lite Summary (Attempt ${attempt})`
              );
              if (text.trim().length > 0) {
                console.log(`[LLMHelper] ✅ Gemini Flash-Lite summary generated successfully (Attempt ${attempt}).`);
                return this.processResponse(text);
              }
            } catch (e: any) {
              notesRungError = e;
              console.warn(`[LLMHelper] ⚠️ Gemini Flash-Lite attempt ${attempt}/${geminiTries} failed: ${e.message}`);
              if (isPermanentKeyError(e)) { geminiKeyDead = true; break; }
              if (attempt < geminiTries) {
                await new Promise(r => setTimeout(r, 1000 * attempt)); // Linear backoff
              }
            }
          }

          // ATTEMPT 4: Gemini Flash (with 2 retries = 3 attempts total)
          if (!geminiKeyDead) console.log(`[LLMHelper] ⚠️ Flash-Lite exhausted. Switching to Gemini Flash...`);
          for (let attempt = 1; attempt <= geminiTries && !geminiKeyDead; attempt++) {
            try {
              const text = await this.withTimeout(
                this.generateWithFlash(contents),
                geminiAttemptMs(45000),
                `Gemini Flash Summary (Attempt ${attempt})`
              );
              if (text.trim().length > 0) {
                console.log(`[LLMHelper] ✅ Gemini Flash summary generated successfully (Attempt ${attempt}).`);
                return this.processResponse(text);
              }
            } catch (e: any) {
              notesRungError = e;
              console.warn(`[LLMHelper] ⚠️ Gemini Flash attempt ${attempt}/${geminiTries} failed: ${e.message}`);
              if (isPermanentKeyError(e)) { geminiKeyDead = true; break; }
              if (attempt < geminiTries) {
                await new Promise(r => setTimeout(r, 1000 * attempt)); // Linear backoff
              }
            }
          }
        } else {
          console.log(`[LLMHelper] Gemini client not initialized — skipping Gemini Flash-Lite / Flash.`);
        }

        // ATTEMPT 5: Gemini Pro
        const maxProRetries = ctx.aheadOfNatively ? 1 : 5;

        if (geminiKeyDead) {
          console.warn(`[LLMHelper] Gemini key rejected (invalid, expired or billing) — skipping the rest of the Gemini summary cascade.`);
        } else if (this.client) {
          console.log(`[LLMHelper] ⚠️ Flash exhausted. Switching to Gemini Pro for robust retry...`);
          for (let attempt = 1; attempt <= maxProRetries; attempt++) {
            try {
              console.log(`[LLMHelper] 🔄 Gemini Pro Attempt ${attempt}/${maxProRetries}...`);
              await this.rateLimiters.gemini.acquire();
              const response = await this.withTimeout(
                // @ts-ignore
                this.client.models.generateContent({
                  model: GEMINI_PRO_MODEL,
                  contents: contents,
                  config: {
                    maxOutputTokens: MAX_OUTPUT_TOKENS,
                    temperature: 0.3,
                  }
                }),
                geminiAttemptMs(60000),
                `Gemini Pro Summary (Attempt ${attempt})`
              );
              const text = response.text || "";

              if (text.trim().length > 0) {
                console.log(`[LLMHelper] ✅ Gemini Pro summary generated successfully.`);
                return this.processResponse(text);
              }
            } catch (e: any) {
              notesRungError = e;
              console.warn(`[LLMHelper] ⚠️ Gemini Pro attempt ${attempt} failed: ${e.message}`);
              if (isPermanentKeyError(e)) break;
              // Aggressive backoff for Pro: 2s, 4s, 8s, 16s (none after the last try).
              if (attempt < maxProRetries) {
                const backoff = 2000 * Math.pow(2, attempt - 1);
                console.log(`[LLMHelper] Waiting ${backoff}ms before next retry...`);
                await new Promise(r => setTimeout(r, backoff));
              }
            }
          }
        } else {
          console.log(`[LLMHelper] Gemini client not initialized — skipping Gemini Pro.`);
        }
        return null;
      } });
    } else {
      console.log(`[LLMHelper] Gemini client not initialized — skipping the Gemini summary cascade.`);
    }

    for (const call of this.keyTextCalls()) {
      if (call.name === selectedCall?.name) continue;
      own.push({ name: call.name, limits: this.notesModelLimitsFor(this.keyTextCallModel(call.name)), run: () => tryKeySummary(call) });
    }

    // Ollama (local). The app sends it at most a 16k window
    // (ollamaRequestContext), so it never qualifies: a last resort that still
    // gives users without ANY cloud key a usable summary path. Honors the
    // post_call_summary scope gate via the same check used at the top of the
    // function. resolveLocalSystemPrompt gives a 7B coder model the tiny prompt.
    if (this.useOllama) {
      own.push({ name: 'Ollama', limits: null, run: async () => {
          try {
            console.log(`[LLMHelper] ⚠️ Cloud providers exhausted. Falling back to local Ollama for summary...`);
            const ollamaSystemPrompt = this.resolveLocalSystemPrompt(systemPrompt);
            const text = await this.withTimeout(
              this.callOllama(`Context:\n${context}`, undefined, ollamaSystemPrompt),
              120000,
              'Ollama Summary'
            );
            if (text.trim().length > 0) {
              console.log(`[LLMHelper] ✅ Ollama summary generated successfully.`);
              return this.processResponse(text);
            }
          } catch (e: any) {
            notesRungError = e;
            console.warn(`[LLMHelper] ⚠️ Ollama summary failed: ${e.message}`);
          }
        return null;
      } });
    }

    // A qualifying rung that failed in the last 10 minutes runs after Natively
    // this time: one notes job makes a call per transcript chunk, and a dead
    // provider ahead of Natively would otherwise stall every one of them.
    const now = Date.now();
    for (const r of own) {
      const failedAt = this.notesFailures().get(r.name);
      if (failedAt !== undefined && now - failedAt < NOTES_RUNG_FAILURE_MEMORY_MS) r.demoted = true;
    }
    const plan = orderNotesRungs(own, nativelyRung, this.nativelyIsActiveModel());
    console.log(`[LLMHelper] Summary order: ${plan.map((r) => r === nativelyRung ? r.name
      : `${r.name} (${r.limits ? `${r.limits.input}/${r.limits.output}` : 'limits unknown'}${!qualifiesForNotes(r.limits) ? ', last resort' : r.demoted ? ', failed recently' : ''})`).join(' → ') || 'none'}`);
    const nativelyAt = nativelyRung ? plan.indexOf(nativelyRung) : -1;
    const startedAt = Date.now();
    for (let i = 0; i < plan.length; i++) {
      const rung = plan[i];
      const aheadOfNatively = nativelyAt > i;
      // The caller's budget is spent and Natively is still to come: go to it
      // rather than open another own rung the caller will not wait for.
      if (aheadOfNatively && opts?.timeoutMs && Date.now() - startedAt >= opts.timeoutMs) {
        console.log(`[LLMHelper] Summary budget spent; skipping ${rung.name} for Natively.`);
        continue;
      }
      notesRungError = undefined;
      const text = await rung.run({ aheadOfNatively });
      if (text !== null) {
        this.notesFailures().delete(rung.name);
        return text;
      }
      if (rung !== nativelyRung && qualifiesForNotes(rung.limits) && isNotesProviderFailure(notesRungError)) {
        this.notesFailures().set(rung.name, Date.now());
      }
    }

    throw new Error("Failed to generate summary after all fallback attempts.");
  }

  public async switchToOllama(model?: string, url?: string): Promise<void> {
    // Switching to a DIFFERENT Ollama model (or host): unload the old pinned model
    // so we don't keep two models resident. The new model re-pins on next prewarm.
    if (this.useOllama && this.ollamaModel && (model ? model !== this.ollamaModel : false)) {
      this.releaseOllamaPin(this.ollamaModel);
    } else if (this.useOllama && url && url !== this.ollamaUrl) {
      // Changing host: the pin lived on the old host; just reset the local flag.
      this.ollamaKeepAlive = "30m";
    }
    this.useOllama = true;
    if (url) this.ollamaUrl = url;
    // URL/model change invalidates the per-model vision cache from a prior host.
    this.ollamaVisionCache.clear();
    this.ollamaVisionModel = null;
    this.ollamaVisionNegativeUntil = 0;

    if (model) {
      this.ollamaModel = model;
    } else {
      // Auto-detect first available model
      await this.initializeOllamaModel();
    }

    // Resolve the best vision-capable installed model for screenshots (may
    // differ from the primary text model). Fire-and-forget; the vision chain
    // also probes (bounded) on the first image request.
    this.refreshOllamaVisionModel().catch(() => { });

    console.log(`[LLMHelper] Switched to Ollama: ${this.ollamaModel} at ${this.ollamaUrl}`);
  }

  public async switchToGemini(apiKey?: string, modelId?: string): Promise<void> {
    if (modelId) {
      this.geminiModel = modelId;
    }

    if (apiKey !== undefined) {
      const trimmed = apiKey.trim();
      if (!trimmed) {
        this.apiKey = null;
        this.client = null;
        throw new Error("No Gemini API key provided and no existing client");
      }
      this.apiKey = trimmed;
      this.client = new GoogleGenAI({
        apiKey: trimmed,
        httpOptions: { apiVersion: "v1alpha" }
      });
    } else if (!this.client) {
      throw new Error("No Gemini API key provided and no existing client");
    }

    if (this.useOllama) this.releaseOllamaPin(this.ollamaModel);
    this.useOllama = false;
    this.customProvider = null;
    // console.log(`[LLMHelper] Switched to Gemini: ${this.geminiModel}`);
  }

  public async switchToCustom(provider: CustomProvider): Promise<void> {
    if (this.useOllama) this.releaseOllamaPin(this.ollamaModel);
    this.customProvider = provider;
    this.useOllama = false;
    this.client = null;
    this.groqClient = null;
    this.openaiClient = null;
    this.claudeClient = null;
    console.log(`[LLMHelper] Switched to Custom Provider: ${provider.name}`);
  }

  public async testConnection(): Promise<{ success: boolean; error?: string }> {
    try {
      if (this.useOllama) {
        const available = await this.ensureOllamaModelSelected();
        if (!available) {
          return { success: false, error: `Ollama not available at ${this.ollamaUrl}` };
        }
        // Test with a simple prompt
        await this.callOllama("Hello");
        return { success: true };
      } else {
        if (!this.client) {
          return { success: false, error: "No Gemini client configured" };
        }
        // Test with a simple prompt using the selected model
        const text = await this.generateContent([{ text: "Hello" }])
        if (text) {
          return { success: true };
        } else {
          return { success: false, error: "Empty response from Gemini" };
        }
      }
    } catch (error: any) {
      return { success: false, error: error.message };
    }
  }
  /**
   * Universal Chat (Non-streaming)
   */
  public async chat(message: string, imagePaths?: string[], context?: string, systemPromptOverride?: string, skipModeInjection: boolean = false): Promise<string> {
    // F3 (code-review 2026-08-14): this is a BUFFERED caller — nothing is
    // shown to a user mid-stream, so the streaming path's "end by returning,
    // never throw" contract does not apply here. When the post-commit
    // truncation sentinel fires (provider died after first token, runaway
    // cap), a partial buffer must surface as an ERROR — callers like
    // modes:generate-from-brief persist this return value as a completed
    // generation, which is exactly how mid-sentence artifacts were saved.
    const { stream, outcome } = this.streamChatWithOutcome(message, imagePaths, context, systemPromptOverride, false, skipModeInjection);
    let fullResponse = "";
    for await (const chunk of stream) {
      fullResponse += chunk;
    }
    if (outcome.truncated) {
      throw new Error('Generation ended before completion (provider stream truncated) — partial output discarded rather than saved as complete.');
    }
    return fullResponse;
  }

}
