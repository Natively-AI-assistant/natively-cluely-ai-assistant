// The app's one answer tracer, and the words the answer paths use with it
// (answerTraceCore.mjs says what an answer event is). ipcHandlers and the
// IntelligenceEngine share it, so one request sends one event wherever it ends.
//
// Nothing here awaits, throws, or reads a word of a question or an answer.

import { randomUUID } from 'crypto';
import {
  answeringAi,
  createAnswerTracer,
  type AnswerEnding,
  type AnsweringAi,
  type OwnAis,
} from './answerTraceCore.mjs';
import { aiErrorFields, refusedAi } from './userRunAi.mjs';
import { tracerNow } from './PiLatencyTracer';
import { telemetryService } from './TelemetryService';
import {
  accountOrSetupKind,
  classifyProviderError,
  isProvidersExhaustedError,
  providerRejectionUserMessage,
} from '../../llm/providerErrorClassifier';
import { PROVIDER_CIRCUIT_OPEN_CODE, TURN_CALL_BUDGET_EXHAUSTED_CODE } from '../../llm/providerCallBudget';

export type { AnswerEnding, AnsweringAi, OwnAis };

export const answerTracer = createAnswerTracer({
  now: tracerNow,
  emit: (name, properties) => {
    if (name === 'answer_finished') telemetryService.track({ name: 'answer_finished', properties });
    else telemetryService.track({ name: 'answer_waiting', properties });
  },
});

/** One What-to-answer request, from its first run to its end. A press that is restarted, or asked again with a cropped screenshot, keeps its own. */
export interface AnswerRef {
  /** The request's id: its trace's requestId. */
  id?: string;
  /** The abort signal of the run that answers it: who answered is kept under it. */
  signal?: AbortSignal;
  mode?: string;
  /** It went to an AI. */
  sent?: boolean;
  /** How a draft ended, for when Auto Answer takes it. */
  ending?: AnswerEnding;
  /** A draft taken over while it ran: the reveal ends the request, not the run. */
  revealing?: boolean;
  /** Another answer took its place, or the user stopped it: it returns no answer, and nothing went wrong. */
  replaced?: boolean;
}

/** Anything that can say who answered (LLMHelper; the fakes in tests may not). */
type AnsweringHelper = { answeredBy?: (signal: AbortSignal | undefined | null) => AnsweringAi | null } | null | undefined;

/**
 * Who an answer is down to. When it ended in an error (`threw`, or one shown as its text), that is the last AI that
 * was really asked, with its own error: not one the app held back after it (switched off, not set up, skipped after
 * repeated failures), and not the first error of the chain. When none was asked, a setting, the set-up or a privacy
 * rule is the cause wherever it sits: the breaker and the call limit only say that something had failed before.
 */
function answeredBy(llmHelper: unknown, signal: AbortSignal | undefined | null, threw?: unknown): AnsweringAi | null {
  try {
    const last = (llmHelper as AnsweringHelper)?.answeredBy?.(signal) ?? null;
    const ended = last?.error ?? threw;
    if (!last || !ended) return last;
    const tried: { ai: AnsweringAi; end: AnswerEnding }[] = [];
    for (let ai: AnsweringAi | undefined = { ...last, failed: last.failed ?? ended }; ai; ai = ai.before) tried.push({ ai, end: failedEnding(ai.failed) });
    const { ai } = tried.find((t) => !t.end.unreached) ?? tried.find((t) => t.end.errorKind !== 'held_back') ?? tried[0];
    // Natively's own limit is said in full only by what the answer ended with (a trial, or a plan).
    const own = ai.provider === 'natively' && accountOrSetupKind(ended);
    return { ...ai, error: own ? ended : ai.failed, own: { selected: last.own?.selected, labels: tried.flatMap((t) => t.ai.own?.labels ?? []) } };
  } catch { return null; }
}

/** The active mode as the event names it: a built-in mode's id, or 'custom'. */
export function answerModeId(mode: { templateType?: string; isCustom?: boolean } | null | undefined): string | undefined {
  return mode ? (mode.isCustom ? 'custom' : mode.templateType) : undefined;
}

/** The last provider's own error, when the whole chain failed. */
function rootError(err: unknown): unknown {
  let e = err;
  for (let i = 0; i < 4 && isProvidersExhaustedError(e) && (e as { cause?: unknown }).cause; i++) e = (e as { cause?: unknown }).cause;
  return e;
}

const NETWORK_CODE_RE = /^(?:ECONN|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|EPIPE|UND_ERR)/;
/** The app's own words for "no AI can take this": none set up or switched on, or none that reads the screenshot. */
const NO_USABLE_AI_RE = /^No vision-capable provider configured\b|\bNo AI provider is available\b|\bswitched off in Settings > AI Providers|\bdisabled in local-only mode\b|\bNot signed in to ChatGPT\b|\bdisabled or ChatGPT is signed out\b|\bclient not initialized$|^Natively API key not set$|^Trial token not found$|^(?:Custom|cURL) provider not configured$/;
/** The app's own words for a saved endpoint it will not call (an address inside a cloud's own network). */
const REFUSED_ENDPOINT_RE = /^Custom provider endpoint refused: /;
const TOO_LARGE_RE = /\b413\b|request too large|context[_ ]length|maximum context|prompt is too long/i;

/** Why an AI call failed, as one of ANSWER_ERROR_KINDS. The same sorts the app words its notices by (providerErrorClassifier.ts). */
export function answerErrorKind(err: unknown): string {
  // The app's own refusal to call an AI that keeps failing. It is worded like an AI's 503 (providerCallBudget.ts).
  const code = (err as { code?: unknown } | null | undefined)?.code;
  if (code === PROVIDER_CIRCUIT_OPEN_CODE || code === TURN_CALL_BUDGET_EXHAUSTED_CODE) return 'held_back';
  const own = accountOrSetupKind(err);
  if (own) return own;
  if (NO_USABLE_AI_RE.test(String((err as { message?: unknown })?.message ?? ''))) return 'no_provider';
  // A privacy setting held it back (visionPolicy.ts, ProviderRouter.ts; by name, as each bundle has its own class).
  if (/^(?:VisionPolicyError|ProviderScopeError)$/.test(String((err as { name?: unknown })?.name ?? ''))) return 'not_sent';
  if (REFUSED_ENDPOINT_RE.test(String((err as { message?: unknown })?.message ?? ''))) return 'not_sent';
  if (TOO_LARGE_RE.test(String((err as { message?: unknown })?.message ?? err ?? ''))) return 'too_large';
  if (providerRejectionUserMessage(err)) return 'rejected';
  const c = classifyProviderError(err);
  switch (c.kind) {
    case 'rate_limit': case 'auth': case 'overloaded': case 'timeout': case 'network': return c.kind;
    case 'server_error': if (c.code !== 'unknown_error') return 'server_error';
  }
  // The words said nothing: the error's own status or code may (Node's fetch says only "fetch failed").
  const e = err as { status?: unknown; statusCode?: unknown; code?: unknown; message?: unknown; cause?: { code?: unknown } } | null | undefined;
  const status = Number(e?.status ?? e?.statusCode);
  if (status === 429) return 'rate_limit';
  if (status === 401 || status === 403) return 'auth';
  if (status === 413) return 'too_large';
  if (status >= 500 && status < 600) return 'server_error';
  if (NETWORK_CODE_RE.test(String(e?.code ?? e?.cause?.code ?? '')) || /^fetch failed$/i.test(String(e?.message ?? ''))) return 'network';
  return 'other';
}

/** The kinds the app gives before an AI is sent anything, whichever AI was named. */
const UNREACHED_KINDS = new Set(['no_provider', 'not_sent', 'held_back']);

/** It ended in an error: the AI's, when no other AI answered, or one from before any AI was reached. */
export function failedEnding(err: unknown): AnswerEnding {
  try {
    const error = rootError(err);
    const errorKind = answerErrorKind(error);
    return { outcome: 'failed', errorKind, error, ...(UNREACHED_KINDS.has(errorKind) ? { unreached: true } : {}) };
  } catch { return { outcome: 'failed', error: err }; }
}

/** How a stream ended, as StreamOutcome, the What-to-answer sink and the answer's own deadline report it. */
export interface AnswerStreamEnd {
  /** Nothing readable came. */
  empty?: boolean;
  /** The app stopped waiting for it, and what came is not whole. */
  timedOut?: boolean;
  truncated?: boolean;
  /** What the AI's call threw, when the path put it into words (or left the answer empty) instead of throwing it on. */
  error?: unknown;
  /** Words of the answer had already come when it threw. */
  errorAfterText?: boolean;
}

/** How a stream that ran to its end left the answer. `who`: what nameAnsweringAi gave for it. */
export function streamEnding(who: AnsweringAi | null, end?: AnswerStreamEnd | null): AnswerEnding {
  // `who.error` is the named AI's own error; `end.error` is the same one, unless another AI was asked after it.
  if (end?.error && end.errorAfterText) return { outcome: 'answered', errorKind: 'cut_off', error: who?.error ?? end.error };
  if (who?.error) return failedEnding(who.error);
  if (end?.error) return failedEnding(end.error);
  if (end?.empty) return { outcome: 'empty', errorKind: end.timedOut ? 'timeout' : 'no_text' };
  return end?.truncated || end?.timedOut ? { outcome: 'answered', errorKind: 'cut_off' } : { outcome: 'answered' };
}

/**
 * Names the AI that gave the answer asked for with `signal`. Read it when the answer's stream ends: a later repair on
 * the same signal is another call. `threw`: the error the stream ended with, when it threw one.
 */
export function nameAnsweringAi(requestId: string, llmHelper: unknown, signal: AbortSignal | undefined | null, threw?: unknown): AnsweringAi | null {
  const who = answeredBy(llmHelper, signal, threw);
  if (who?.provider) answerTracer.providerStarted(requestId, who);
  else answerTracer.ownAis(requestId, who?.own);
  return who;
}

/** The AIs the user runs themselves, as LLMHelper has them now (userRunAi.mjs). */
function ownAisOf(llmHelper: unknown): OwnAis | undefined {
  try { return (llmHelper as { ownAis?: () => OwnAis } | null | undefined)?.ownAis?.(); } catch { return undefined; }
}

/**
 * The error fields for an event about a call the app made under `signal` after the answer (a correction of its code).
 * The same rule as for the answer: an AI the user runs never sends its own error text (controller ruling AR13).
 */
export function callErrorFields(llmHelper: unknown, signal: AbortSignal | undefined | null, err: unknown): Record<string, unknown> {
  try {
    const who = answeredBy(llmHelper, signal, err);
    const error = who?.error ?? err;
    const { errorKind } = failedEnding(error);
    const now = ownAisOf(llmHelper);
    return aiErrorFields(error, {
      provider: who?.provider ?? refusedAi(who?.own?.selected ?? now?.selected, errorKind),
      errorKind,
      labels: [...(who?.own?.labels ?? []), ...(now?.labels ?? [])],
    });
  } catch { return { error_type: 'unknown', error_message: '' }; }
}

/**
 * The request is over, however it ended; for a `finally`. `stop` is what ended it
 * early (a stop kind, or the error that got out), used only when the code that ran
 * said nothing about the ending.
 *
 * A request whose every word came from the app (a source had to be chosen) went to
 * no AI, so it sends nothing, unless those words were an error.
 */
export function settleAnswer(requestId: string | undefined, llmHelper: unknown, signal: AbortSignal | undefined | null, stop?: string | AnswerEnding | null): void {
  try {
    if (!requestId) return;
    answerTracer.ownAis(requestId, ownAisOf(llmHelper));
    const ending = typeof stop === 'string' ? { errorKind: stop } : stop ?? undefined;
    if (!answerTracer.knowsWho(requestId)) {
      const canTell = Boolean(signal) && typeof (llmHelper as AnsweringHelper)?.answeredBy === 'function';
      if (!nameAnsweringAi(requestId, llmHelper, signal)?.provider && canTell) answerTracer.unsent(requestId, ending);
    }
    answerTracer.finished(requestId, ending);
  } catch { /* diagnostics never break an answer */ }
}

/** A question that was refused with an error before it became an answer request: its one event. */
export function refusedAnswer(asked: { trigger: 'press' | 'typed'; mode?: string; at?: number }, ending: AnswerEnding, llmHelper?: unknown): void {
  try {
    const id = `refused_${randomUUID()}`;
    answerTracer.submitted(id, asked);
    answerTracer.ownAis(id, ownAisOf(llmHelper));
    answerTracer.finished(id, ending);
  } catch { /* diagnostics never break an answer */ }
}

/** Who a Direct Assist rung is. `local`: the selected endpoint is on this computer or its network. */
export function directAssistAi(rung: { provider: string; model: string }, local: boolean): AnsweringAi {
  return answeringAi(rung.provider, { model: rung.model, local: local && (rung.provider === 'custom' || rung.provider === 'curl') });
}

/** Direct Assist's error codes (direct-assist/types.ts) as ANSWER_ERROR_KINDS. */
const DIRECT_ASSIST_KINDS: Record<string, string> = {
  NO_PROVIDER_CONFIGURED: 'no_provider',
  MODEL_UNAVAILABLE: 'rejected',
  INVALID_REQUEST: 'not_sent',
  DIRECT_ASSIST_DISABLED: 'not_sent',
  DIRECT_ASSIST_KILLED: 'not_sent',
  SKILL_NOT_FOUND: 'not_sent',
  SKILL_DISABLED: 'not_sent',
  MODEL_DOES_NOT_SUPPORT_IMAGES: 'no_provider',
  SCREENSHOT_BLOCKED_BY_PRIVACY: 'not_sent',
  TRANSCRIPT_BLOCKED_BY_PRIVACY: 'not_sent',
  INVALID_ATTACHMENT: 'not_sent',
  CONTEXT_TOO_LARGE: 'too_large',
  AUTH_FAILED: 'auth',
  RATE_LIMITED: 'rate_limit',
  QUOTA_EXHAUSTED: 'rate_limit',
  TRIAL_ENDED: 'trial_ended',
  PLAN_LIMIT: 'plan_limit',
  CONNECT_TIMEOUT: 'timeout',
  STREAM_IDLE_TIMEOUT: 'timeout',
  INCOMPLETE_STREAM: 'no_text',
};

/** The checks Direct Assist makes before it sends: no AI saw the request, though its `start` named one. */
const DIRECT_ASSIST_UNREACHED = new Set(['no_provider', 'not_sent', 'too_large']);

type DirectAssistFailure = { code?: string; message?: string; detail?: string; status?: number; unreachable?: boolean };
type DirectAssistAttempt = DirectAssistFailure & { provider: string; model: string; reason: string };
type DirectAssistTold = DirectAssistFailure & { attempts?: readonly DirectAssistAttempt[] };

function directAssistKind(e: DirectAssistFailure | undefined): string {
  return DIRECT_ASSIST_KINDS[e?.code ?? '']
    ?? (NO_USABLE_AI_RE.test(e?.detail ?? '') || NO_USABLE_AI_RE.test(e?.message ?? '') ? 'no_provider' : undefined)
    ?? (e?.unreachable ? 'network' : e?.code === 'PROVIDER_ERROR' && typeof e.status === 'number' && e.status >= 500 ? 'server_error' : 'other');
}

/** The first AI that was sent the request, when the selected one never was (it cannot read the screenshot, it is switched off). */
export function directAssistReached(told: DirectAssistTold | undefined): DirectAssistAttempt | undefined {
  const tried = (told?.attempts ?? []).map((a) => ({ ...a, code: a.reason }));
  const reached = tried.findIndex((a) => !DIRECT_ASSIST_UNREACHED.has(directAssistKind(a)));
  return reached > 0 ? tried[reached] : undefined;
}

/** How a Direct Assist stream that ended in its error event ended. `partial`: words of the answer are on screen. */
export function directAssistEnding(told: DirectAssistTold | undefined, partial: boolean): AnswerEnding {
  const error = directAssistReached(told) ?? told;
  const kind = directAssistKind(error);
  return {
    outcome: partial ? 'answered' : 'failed',
    errorKind: partial ? 'cut_off' : kind,
    ...(!partial && DIRECT_ASSIST_UNREACHED.has(kind) ? { unreached: true } : {}),
    error: { name: 'DirectAssistError', code: error?.code ?? '', status: error?.status, message: error?.detail || error?.message || '' },
  };
}

/** Auto Answer took a draft over: it is an answer request from now, asked now. A draft nobody takes is not one. */
export function adoptDraftAnswer(ref: AnswerRef | null | undefined, llmHelper: unknown): void {
  if (!ref?.id) return;
  answerTracer.submitted(ref.id, { trigger: 'auto_answer', mode: ref.mode });
  if (ref.sent) answerTracer.providerStarted(ref.id, answeredBy(llmHelper, ref.signal));
}
