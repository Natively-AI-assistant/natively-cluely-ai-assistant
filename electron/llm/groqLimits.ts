// Fitting an answer's request to a Groq account's per-minute limits.
//
// Groq's free tier refuses a request for its size alone: qwen3.8-27b takes
// 7,000 tokens in and 1,000 out a minute, gpt-oss 8,000 together, and a meeting
// prompt is often longer. The refusal names the limit and what was asked for
// ("Request too large … Limit 7000, Requested 8744"), so the request can be cut
// to fit and sent again. The limits differ by account, so they are learned from
// the refusals, never written down here.
//
// For live answers only. A request whose whole input matters (meeting notes)
// must go to another provider rather than be cut.

import { trimUserContentToFit } from './localContextTrim';

export interface GroqSizeLimit { kind: 'input' | 'output'; limit: number; requested: number }

type GroqMessage = { role: string; content: unknown };
interface GroqRequest { model: string; messages: GroqMessage[]; max_tokens?: number; max_completion_tokens?: number }

/** Our count is an estimate and Groq's is the one that decides: stay this far under. */
const INPUT_SHARE = 0.92;
const OUTPUT_SHARE = 0.95;
/** Below these an answer is not worth asking for: the caller gets the refusal. */
const MIN_USER_CHARS = 1500;
const MIN_OUTPUT_TOKENS = 200;
/** One for each limit, so a request over both still gets its answer. */
const MAX_REFITS = 2;
/** Then the limit is asked for again: the account may have been upgraded. */
const LEARNED_FOR_MS = 10 * 60_000;

/** Which limit a request was too large for; null for any other error, a used-up minute included. */
export function groqSizeLimit(err: unknown): GroqSizeLimit | null {
  const message = String((err as { message?: unknown } | null)?.message ?? '');
  if (!/Request too large/i.test(message)) return null;
  const numbers = /\((ITPM|OTPM|TPM)\): Limit (\d+),(?: Used \d+,)? Requested (\d+)/.exec(message);
  if (!numbers) return null;
  return { kind: numbers[1] === 'OTPM' ? 'output' : 'input', limit: Number(numbers[2]), requested: Number(numbers[3]) };
}

const textLength = (messages: GroqMessage[]) =>
  messages.reduce((n, m) => n + (typeof m.content === 'string' ? m.content.length : 0), 0);

function capOutput<T extends GroqRequest>(request: T, tokens: number): T | null {
  const field = request.max_completion_tokens !== undefined ? 'max_completion_tokens' : 'max_tokens';
  if (tokens < MIN_OUTPUT_TOKENS || (request[field] ?? Infinity) <= tokens) return null;
  return { ...request, [field]: tokens };
}

/** The last message cut from its top, where the oldest context is; the question is at its end. */
function cutInput<T extends GroqRequest>(request: T, maxChars: number): T | null {
  const last = request.messages.length - 1;
  const user = request.messages[last]?.content;
  // With a picture the tokens are not the text's.
  if (typeof user !== 'string' || request.messages.some((m) => typeof m.content !== 'string')) return null;
  const room = user.length - (textLength(request.messages) - maxChars);
  if (room >= user.length || room < MIN_USER_CHARS) return null;
  const cut = trimUserContentToFit(user, Math.floor(room));
  if (cut.length >= user.length) return null;
  return { ...request, messages: request.messages.map((m, i) => (i === last ? { ...m, content: cut } : m)) };
}

/** The most text Groq would have taken, going by what it counted for this request. */
const charsWithin = (request: GroqRequest, size: GroqSizeLimit) =>
  Math.floor((textLength(request.messages) / size.requested) * size.limit * INPUT_SHARE);

/** `request` made to fit the limit it was refused for, or null when that cannot be done. */
export function fitGroqRequest<T extends GroqRequest>(request: T, size: GroqSizeLimit): T | null {
  return size.kind === 'output'
    ? capOutput(request, Math.floor(size.limit * OUTPUT_SHARE))
    : cutInput(request, charsWithin(request, size));
}

const learned = new Map<string, { chars?: number; output?: number; until: number }>();

/** For a new key, which can be another account's. */
export function forgetGroqLimits(): void { learned.clear(); }

/** Sends the request; when Groq says it is too large, makes it fit and sends it again. */
export async function sendWithinGroqLimits<T extends GroqRequest, R>(
  request: T,
  send: (request: T) => Promise<R>,
  now: () => number = Date.now,
): Promise<R> {
  const known = learned.get(request.model);
  let next = request;
  if (known && known.until > now()) {
    if (known.output) next = capOutput(next, known.output) ?? next;
    if (known.chars && textLength(next.messages) > known.chars) next = cutInput(next, known.chars) ?? next;
  }
  for (let refits = 0; ; refits += 1) {
    try {
      return await send(next);
    } catch (err) {
      const size = refits < MAX_REFITS ? groqSizeLimit(err) : null;
      const smaller = size && fitGroqRequest(next, size);
      if (!size || !smaller) throw err;
      const before = learned.get(request.model);
      learned.set(request.model, {
        ...(before && before.until > now() ? before : {}),
        ...(size.kind === 'output' ? { output: Math.floor(size.limit * OUTPUT_SHARE) } : { chars: charsWithin(next, size) }),
        until: now() + LEARNED_FOR_MS,
      });
      console.warn(`[LLMHelper] Groq: ${request.model} takes ${size.limit} ${size.kind} tokens a minute here, ${size.requested} asked for: sending it shorter`);
      next = smaller;
    }
  }
}
