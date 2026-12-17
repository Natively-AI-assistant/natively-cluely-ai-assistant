// The app's one answer tracer, and the words the answer paths use with it
// (answerTraceCore.mjs says what an answer event is). ipcHandlers and the
// IntelligenceEngine share it, so one request sends one event wherever it ends.
//
// Nothing here awaits, throws, or reads a word of a question or an answer.

import {
  answeringAi,
  createAnswerTracer,
  type AnswerEnding,
  type AnsweringAi,
} from './answerTraceCore.mjs';
import { tracerNow } from './PiLatencyTracer';
import { telemetryService } from './TelemetryService';
import {
  accountOrSetupKind,
  classifyProviderError,
  isProvidersExhaustedError,
  providerRejectionUserMessage,
} from '../../llm/providerErrorClassifier';

export type { AnswerEnding, AnsweringAi };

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
}

/** Anything that can say who answered (LLMHelper; the fakes in tests may not). */
type AnsweringHelper = { answeredBy?: (signal: AbortSignal | undefined | null) => AnsweringAi | null } | null | undefined;

function answeredBy(llmHelper: unknown, signal: AbortSignal | undefined | null): AnsweringAi | null {
  try { return (llmHelper as AnsweringHelper)?.answeredBy?.(signal) ?? null; } catch { return null; }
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
const TOO_LARGE_RE = /\b413\b|request too large|context[_ ]length|maximum context|prompt is too long/i;

/** Why an AI call failed, as one of ANSWER_ERROR_KINDS. The same sorts the app words its notices by (providerErrorClassifier.ts). */
export function answerErrorKind(err: unknown): string {
  const own = accountOrSetupKind(err);
  if (own) return own;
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

/** The AI gave an error and no other AI answered. */
export function failedEnding(err: unknown): AnswerEnding {
  try {
    const error = rootError(err);
    return { outcome: 'failed', errorKind: answerErrorKind(error), error };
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
  if (who?.error) return failedEnding(who.error);
  if (end?.error && !end.errorAfterText) return failedEnding(end.error);
  if (end?.error) return { outcome: 'answered', errorKind: 'cut_off', error: end.error };
  if (end?.empty) return { outcome: 'empty', errorKind: end.timedOut ? 'timeout' : 'no_text' };
  return end?.truncated || end?.timedOut ? { outcome: 'answered', errorKind: 'cut_off' } : { outcome: 'answered' };
}

/** Names the AI that gave the answer asked for with `signal`. Read it when the answer's stream ends: a later repair on the same signal is another call. */
export function nameAnsweringAi(requestId: string, llmHelper: unknown, signal: AbortSignal | undefined | null): AnsweringAi | null {
  const who = answeredBy(llmHelper, signal);
  if (who?.provider) answerTracer.providerStarted(requestId, who);
  return who;
}

/**
 * The request is over, however it ended; for a `finally`. `stop` is what ended it
 * early, used only when the code that ran said nothing about the ending.
 *
 * A request whose every word came from the app (a privacy setting kept it on this
 * computer, a source had to be chosen) went to no AI, so it sends nothing.
 */
export function settleAnswer(requestId: string | undefined, llmHelper: unknown, signal: AbortSignal | undefined | null, stop?: string | null): void {
  try {
    if (!requestId) return;
    if (!answerTracer.knowsWho(requestId)) {
      const canTell = Boolean(signal) && typeof (llmHelper as AnsweringHelper)?.answeredBy === 'function';
      if (!nameAnsweringAi(requestId, llmHelper, signal) && canTell) answerTracer.unsent(requestId);
    }
    answerTracer.finished(requestId, stop ? { errorKind: stop } : undefined);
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
  MODEL_DOES_NOT_SUPPORT_IMAGES: 'not_sent',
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

/** How a Direct Assist stream that ended in its error event ended. `partial`: words of the answer are on screen. */
export function directAssistEnding(error: { code?: string; message?: string; detail?: string; status?: number; unreachable?: boolean } | undefined, partial: boolean): AnswerEnding {
  const code = error?.code ?? '';
  const status = error?.status;
  const kind = DIRECT_ASSIST_KINDS[code]
    ?? (error?.unreachable ? 'network' : code === 'PROVIDER_ERROR' && typeof status === 'number' && status >= 500 ? 'server_error' : 'other');
  return {
    outcome: partial ? 'answered' : 'failed',
    errorKind: partial ? 'cut_off' : kind,
    error: { name: 'DirectAssistError', code, status, message: error?.detail || error?.message || '' },
  };
}

/** Auto Answer took a draft over: it is an answer request from now, asked now. A draft nobody takes is not one. */
export function adoptDraftAnswer(ref: AnswerRef | null | undefined, llmHelper: unknown): void {
  if (!ref?.id) return;
  answerTracer.submitted(ref.id, { trigger: 'auto_answer', mode: ref.mode });
  if (ref.sent) answerTracer.providerStarted(ref.id, answeredBy(llmHelper, ref.signal));
}
