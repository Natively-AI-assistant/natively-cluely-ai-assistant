/**
 * A Gemini stream that stopped partway (2026-11-29).
 *
 * @google/genai reads the SSE body itself, and a body that stops before the
 * answer is done surfaces as one of two bare errors:
 *
 *     Error: Incomplete JSON segment at the end
 *       The body ENDED CLEANLY with part of an event still in the SDK's buffer
 *       (processStreamResponse in its api client). The server, or something
 *       between us and it, closed the response partway through an event. A
 *       mid-stream error body (`{"error":{"code":503,…}}`) that arrives split
 *       across two network reads lands here too: the SDK only recognises an
 *       error body that comes in one read, so a real 503 loses its status.
 *
 *     TypeError: terminated
 *       The connection itself DROPPED mid-body (undici's word for it).
 *
 * Neither carries a status, and the SDK does not expose what was left in its
 * buffer, so the cause cannot be recovered here. Shown as they were, those
 * words reached the user verbatim ("it kept saying json segment", a Windows
 * 3.2.0 user on gemini-3.5-flash-lite). This turns both into an error of our
 * own: named, retryable, and worded for a person. Before the first token the
 * fallback engines retry it like any other transient failure; after it, each
 * surface keeps its own cut-off behaviour.
 */

export const GEMINI_STREAM_CUT_NAME = 'GeminiStreamCutError';

export const GEMINI_STREAM_CUT_MESSAGE = 'Gemini stopped sending partway through the answer. Try again.';

export class GeminiStreamCutError extends Error {
  public readonly retryable = true;

  constructor() {
    super(GEMINI_STREAM_CUT_MESSAGE);
    this.name = GEMINI_STREAM_CUT_NAME;
  }
}

/** Is this the SDK reporting that the response body stopped partway? */
export function isGeminiSdkStreamCut(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const message = String(err.message ?? '').trim();
  // Only the bare errors: an ApiError carries a real status and stays itself.
  if (err.name === 'Error') return message === 'Incomplete JSON segment at the end';
  if (err.name === 'TypeError') return message === 'terminated';
  return false;
}

/**
 * Matched by name, not instanceof: the build inlines this module into more
 * than one bundle, so an error thrown from one can fail instanceof in another.
 */
export function isGeminiStreamCut(err: unknown): boolean {
  return (err as { name?: unknown } | null)?.name === GEMINI_STREAM_CUT_NAME;
}
