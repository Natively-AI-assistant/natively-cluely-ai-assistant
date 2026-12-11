// electron/llm/notesModelLimits.ts
//
// Which models may write meeting notes ahead of Natively AI (Evin, 2026-12-09):
// a user's own model qualifies only with at least 64k tokens of INPUT and 64k
// tokens of OUTPUT, so a long meeting never overflows it. Anything smaller, or
// anything whose limits are not known, stays in the chain as a LAST RESORT
// after Natively, so nobody who gets notes today stops getting them.
//
// Limits come from, in order:
//   1. what a gateway reported for the model (LiteLLM /model/info, 9Router
//      /v1/models), passed in by the caller;
//   2. the table below, documented figures checked against each provider's
//      model page on 2026-12-09.
// No answer means "unknown", and unknown never qualifies. The app's general
// capability table (modelCapabilities.ts) cannot be used here: it assumes 128k
// in and 4k out for every cloud model and for any id it does not know.
//
// Platform note: pure data and string matching, identical on macOS and Windows.

import { stripProviderRoutingPrefix } from './modelCapabilities';

export const NOTES_MIN_INPUT_TOKENS = 64_000;
export const NOTES_MIN_OUTPUT_TOKENS = 64_000;

export interface ModelLimits {
  input: number;
  output: number;
}

const GEMINI_3: ModelLimits = { input: 1_048_576, output: 65_536 };

// Exact ids, plus one family rule for Gemini 3.x, whose Flash, Flash-Lite and
// Pro pages all give the same 1,048,576 / 65,536.
const KNOWN_LIMITS: ReadonlyArray<[RegExp, ModelLimits]> = [
  // ai.google.dev/gemini-api/docs/models: gemini-3.8-flash, gemini-3.1-flash-lite,
  // gemini-3.1-pro-preview. Antigravity serves the same models (gemini-3-flash,
  // gemini-3.6-flash-low...).
  [/^gemini-3(?:\.\d+)?-(?:flash|flash-lite|pro)(?:-(?!.*(?:image|tts|audio|live|embedding))[a-z0-9.-]+)?$/i, GEMINI_3],
  // developers.openai.com/api/docs/models/gpt-5.4: 1,050,000 context, 128,000 out.
  [/^gpt-5\.4$/i, { input: 1_050_000, output: 128_000 }],
  // developers.openai.com/api/docs/models/gpt-5.6-luna (the Codex default):
  // 922,000 max input, 128,000 out.
  [/^gpt-5\.6-luna$/i, { input: 922_000, output: 128_000 }],
  // platform.claude.com models overview: 1M context; output 64k on the 4.6
  // launch page, 128k on the reference page. The lower figure is used.
  [/^claude-sonnet-4-6$/i, { input: 1_000_000, output: 64_000 }],
  // api-docs.deepseek.com/quick_start/pricing: V4 Flash (served as
  // deepseek-flash) and V4 Pro, 1M context / 384K output each.
  [/^deepseek-(?:flash|v4-pro)$/i, { input: 1_000_000, output: 384_000 }],
  // Claude families: output = the caps the app already sends
  // (LLMHelper.getClaudeMaxOutput); every Claude model since 3.x has at least
  // a 200k window (platform.claude.com models overview).
  [/^claude-opus-4-[01](?:\D|$)/i, { input: 200_000, output: 32_000 }],
  [/^claude-(?:opus|sonnet|fable|mythos)-5|^claude-haiku-5-5/i, { input: 200_000, output: 128_000 }],
  [/^claude-opus-4-/i, { input: 200_000, output: 128_000 }],
  [/^claude-(?:sonnet-4-|haiku-4-5|mythos)/i, { input: 200_000, output: 64_000 }],
  // OpenAI gpt-5.x / gpt-6.x: 128k output (modelCapabilities.getOpenAiMaxOutput);
  // 272k is the standard window the gpt-5 family documents.
  // `-chat` variants (gpt-5-chat-latest: 16,384 out) and audio/image/realtime
  // ids are excluded.
  [/^gpt-[56](?:\.\d+)?(?:-(?!.*(?:chat|audio|image|realtime|transcribe|tts|search))[a-z0-9.-]+)?$/i, { input: 272_000, output: 128_000 }],
  // console.groq.com/docs/model/qwen/qwen3.8-27b: 131,072 context, 16,384 out.
  // Listed so the reason it does not qualify is explicit.
  [/^(?:qwen\/)?qwen3\.8-27b$/i, { input: 131_072, output: 16_384 }],
];

/** Documented limits for a model id (gateway prefix allowed), or null. */
export function knownModelLimits(modelId: string | null | undefined): ModelLimits | null {
  if (!modelId) return null;
  const bare = stripProviderRoutingPrefix(modelId.trim()).replace(/^models\//, '');
  const lastSegment = bare.includes('/') ? bare.slice(bare.lastIndexOf('/') + 1) : bare;
  for (const [re, limits] of KNOWN_LIMITS) {
    if (re.test(bare) || re.test(lastSegment)) return limits;
  }
  return null;
}

/**
 * The limits to judge a model by: what its gateway reported when it reported
 * BOTH numbers (it may serve the model with a smaller window than the vendor
 * documents), otherwise the documented figures, otherwise null.
 */
export function resolveModelLimits(
  modelId: string | null | undefined,
  reported?: { input?: number | null; output?: number | null },
): ModelLimits | null {
  const input = Number(reported?.input);
  const output = Number(reported?.output);
  if (Number.isFinite(input) && input > 0 && Number.isFinite(output) && output > 0) {
    return { input: Math.floor(input), output: Math.floor(output) };
  }
  return knownModelLimits(modelId);
}

export function qualifiesForNotes(limits: ModelLimits | null): boolean {
  return !!limits
    && limits.input >= NOTES_MIN_INPUT_TOKENS
    && limits.output >= NOTES_MIN_OUTPUT_TOKENS;
}

/**
 * The order the notes chain runs in. Each group keeps the chain's own order.
 * A qualifying rung marked `demoted` (it failed recently) moves behind Natively,
 * still ahead of the smaller models.
 *   Natively is the Active Model: Natively, qualifying own models, the rest.
 *   Otherwise:                    qualifying own models, Natively, the rest.
 */
export function orderNotesRungs<T extends { limits: ModelLimits | null; demoted?: boolean }>(
  own: readonly T[],
  natively: T | null,
  nativelyIsActiveModel: boolean,
): T[] {
  // `demoted`: a qualifying rung that failed recently waits behind Natively,
  // but still ahead of the small models; with no Natively rung it just moves
  // to the end of the qualifying group.
  const capable = own.filter((r) => qualifiesForNotes(r.limits) && !r.demoted);
  const capableDemoted = own.filter((r) => qualifiesForNotes(r.limits) && r.demoted);
  const small = own.filter((r) => !qualifiesForNotes(r.limits));
  if (!natively) return [...capable, ...capableDemoted, ...small];
  return nativelyIsActiveModel
    ? [natively, ...capable, ...capableDemoted, ...small]
    : [...capable, natively, ...capableDemoted, ...small];
}
