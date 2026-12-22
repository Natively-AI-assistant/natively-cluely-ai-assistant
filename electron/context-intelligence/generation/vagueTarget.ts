/**
 * "Nice. And how would you make it faster?" (2026-12-22). The question does not say what is slow, and the answers took one
 * meaning without saying so (a long answer on the time to work out the estimate, when the delivery itself or the service
 * response could as well be meant): flagged in 5 of 5 live recordings of both builds. Replayed on the recorded request,
 * 16 times each: 0 of 16 named the meaning or asked without the note, 16 of 16 with it, same length (about 100 words).
 *
 * Read in code, kept narrow: a heard question in a technical interview or looking-for-work meeting that asks how to make
 * "it", "that" or "this" faster, cheaper, cheaper to run, smaller, simpler, more reliable or scale, with no noun after it
 * ("make it faster", "how would you speed that up", "how would you improve this"). A named thing ("make the API faster")
 * is not matched. NATIVELY_VAGUE_TARGET=0 turns it off. Text only: the same on macOS and Windows.
 */
const VAGUE_RE = /\b(?:make|get|keep|run)\s+(?:it|that|this)\s+(?:a (?:lot |bit )?)?(?:faster|quicker|cheaper|smaller|simpler|lighter|leaner|more (?:reliable|robust|efficient|scalable)|scale)\b(?!\s+(?:to|for|than|on|in|at)\b)|\bspeed\s+(?:it|that|this)\s+up\b|\b(?:improve|optimi[sz]e|scale)\s+(?:it|that|this)\b(?!\s+(?:for|to|with|by|using)\b)/i;
/** A question about what the user would do, not about what they did or what happened. */
const WOULD_RE = /\b(?:would|could|can|should|might|you'd|you could)\b/i;
const PAST_RE = /\b(?:did|have|had|were|was|ever)\b/i;
const MODES = new Set(['technical-interview', 'looking-for-work']);

export const VAGUE_TARGET_NOTE = '\n("Faster" or "better" here does not say what is slow or weak: the question names no part. Open with one short clause saying which part you take it to mean, or ask which one is meant, and answer only that one.)';

export function vagueTargetNote(input: { question: string | undefined; heard: boolean; modeId: string | undefined }): string {
  if (process.env.NATIVELY_VAGUE_TARGET === '0' || !input.heard || !MODES.has(String(input.modeId))) return '';
  const q = String(input.question ?? '').replace(/\s*\((?:referring to|follow-up to|rephrasing request):[\s\S]*\)\s*$/, '');
  return q.length > 0 && q.length <= 160 && VAGUE_RE.test(q) && WOULD_RE.test(q) && !PAST_RE.test(q) ? VAGUE_TARGET_NOTE : '';
}
